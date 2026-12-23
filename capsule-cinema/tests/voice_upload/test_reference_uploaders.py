"""Offline tests for the S3 / OSS / GCS reference media uploaders.

The managed venv does not install boto3, oss2 or google-cloud-storage yet, so
each test injects a fake SDK module into ``sys.modules``. No network calls are
made and the TOS path is checked with a fake ``tos`` module too.
"""

import hashlib
import os
import sys
import tempfile
import types
import unittest
from datetime import timedelta
from pathlib import Path
from unittest import mock

from custom_tools.video_generation import reference_media
from custom_tools.video_generation.reference_media import (
    GcsUploader,
    MediaUploadError,
    OssUploader,
    S3Uploader,
    TosUploader,
    configured_uploader_name,
    get_uploader,
)


def env(**values):
    return mock.patch.dict(os.environ, values, clear=True)


def expected_key(prefix, path):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return f"{prefix}{digest[:24]}{path.suffix.lower()}"


# --------------------------------------------------------------------------- #
# Fake AWS SDK                                                                #
# --------------------------------------------------------------------------- #


class FakeConfig:
    def __init__(self, **kwargs):
        self.kwargs = kwargs


class FakeS3Client:
    instances = []

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        self.uploads = []
        self.presigns = []
        FakeS3Client.instances.append(self)

    def upload_file(self, filename, bucket, key, ExtraArgs=None):
        self.uploads.append((filename, bucket, key, ExtraArgs))

    def generate_presigned_url(self, client_method, Params=None, ExpiresIn=None):
        self.presigns.append((client_method, Params, ExpiresIn))
        return "https://s3.example.com/signed"

    def put_object(self, **kwargs):
        self.uploads.append(kwargs)


def fake_aws_modules():
    boto3 = types.ModuleType("boto3")
    boto3.client = lambda service, **kwargs: FakeS3Client(**kwargs)

    botocore = types.ModuleType("botocore")
    botocore.__path__ = []
    config_module = types.ModuleType("botocore.config")
    config_module.Config = FakeConfig
    botocore.config = config_module

    return {"boto3": boto3, "botocore": botocore, "botocore.config": config_module}


# --------------------------------------------------------------------------- #
# Fake OSS SDK                                                                #
# --------------------------------------------------------------------------- #


class FakeOssAuth:
    def __init__(self, access_key, secret_key):
        self.access_key = access_key
        self.secret_key = secret_key


class FakeOssBucket:
    instances = []

    def __init__(self, auth, endpoint, bucket):
        self.auth = auth
        self.endpoint = endpoint
        self.bucket = bucket
        self.uploads = []
        self.signs = []
        FakeOssBucket.instances.append(self)

    def put_object_from_file(self, key, filename):
        self.uploads.append((key, filename))

    def sign_url(self, method, key, expires):
        self.signs.append((method, key, expires))
        return "https://oss.example.com/signed"


def fake_oss_module():
    module = types.ModuleType("oss2")
    module.Auth = FakeOssAuth
    module.Bucket = FakeOssBucket
    return module


# --------------------------------------------------------------------------- #
# Fake Google Cloud Storage SDK                                               #
# --------------------------------------------------------------------------- #


class FakeBlob:
    instances = []
    fail_signing = False

    def __init__(self, bucket, key):
        self.bucket = bucket
        self.key = key
        self.uploaded = []
        self.signed = []
        FakeBlob.instances.append(self)

    def upload_from_filename(self, filename, content_type=None):
        self.uploaded.append((filename, content_type))

    def generate_signed_url(self, version=None, expiration=None, method=None):
        if FakeBlob.fail_signing:
            raise ValueError("you need a private key to sign credentials")
        self.signed.append((version, expiration, method))
        return "https://gcs.example.com/signed"


class FakeGcsBucket:
    instances = []

    def __init__(self, name):
        self.name = name
        self.blobs = {}
        FakeGcsBucket.instances.append(self)

    def blob(self, key):
        blob = FakeBlob(self, key)
        self.blobs[key] = blob
        return blob


class FakeGcsClient:
    instances = []

    def __init__(self, project=None, **kwargs):
        self.project = project
        self.credentials_path = None
        self.buckets = []
        FakeGcsClient.instances.append(self)

    @classmethod
    def from_service_account_json(cls, filename, project=None, **kwargs):
        client = cls(project=project)
        client.credentials_path = filename
        return client

    def bucket(self, name):
        bucket = FakeGcsBucket(name)
        self.buckets.append(bucket)
        return bucket


def fake_google_modules():
    storage = types.ModuleType("google.cloud.storage")
    storage.Client = FakeGcsClient

    cloud = types.ModuleType("google.cloud")
    cloud.__path__ = []
    cloud.storage = storage

    google = types.ModuleType("google")
    google.__path__ = []
    google.cloud = cloud

    return {
        "google": google,
        "google.cloud": cloud,
        "google.cloud.storage": storage,
    }


# --------------------------------------------------------------------------- #
# Fake Tos SDK (regression guard)                                             #
# --------------------------------------------------------------------------- #


class FakeTosClient:
    instances = []
    Http_Method_Get = "GET"

    def __init__(self, access_key, secret_key, endpoint, region):
        self.args = (access_key, secret_key, endpoint, region)
        self.uploads = []
        self.presigns = []
        FakeTosClient.instances.append(self)

    def put_object_from_file(self, bucket, key, filename):
        self.uploads.append((bucket, key, filename))

    def pre_signed_url(self, method, bucket, key, expires=None):
        self.presigns.append((method, bucket, key, expires))
        return types.SimpleNamespace(signed_url="https://tos.example.com/signed")


def fake_tos_module():
    module = types.ModuleType("tos")
    module.TosClientV2 = FakeTosClient
    module.HttpMethodType = types.SimpleNamespace(Http_Method_Get="GET")
    return module


class ReferenceUploaderTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.video = self.tmp / "clip.MP4"
        self.video.write_bytes(b"fake-video-bytes")
        FakeS3Client.instances.clear()
        FakeOssBucket.instances.clear()
        FakeGcsClient.instances.clear()
        FakeGcsBucket.instances.clear()
        FakeBlob.instances.clear()
        FakeBlob.fail_signing = False
        FakeTosClient.instances.clear()

    def tearDown(self):
        self._tmp.cleanup()

    # ---- S3 -------------------------------------------------------------
    def test_s3_custom_endpoint_upload_and_presign(self):
        with env(
            S3_ACCESS_KEY_ID="ak",
            S3_SECRET_ACCESS_KEY="sk",
            S3_BUCKET="bucket",
            S3_REGION="us-east-1",
            S3_ENDPOINT="http://localhost:9000",
            S3_KEY_PREFIX="refs/",
            S3_URL_EXPIRES="120",
        ), mock.patch.dict(sys.modules, fake_aws_modules()):
            uploader = S3Uploader()
            url = uploader.upload(self.video)

        self.assertEqual(url, "https://s3.example.com/signed")
        client = FakeS3Client.instances[-1]
        self.assertEqual(client.kwargs["endpoint_url"], "http://localhost:9000")
        self.assertEqual(client.kwargs["region_name"], "us-east-1")
        self.assertEqual(client.kwargs["aws_access_key_id"], "ak")
        self.assertEqual(client.kwargs["aws_secret_access_key"], "sk")
        self.assertEqual(client.kwargs["config"].kwargs["s3"]["addressing_style"], "path")
        key = expected_key("refs/", self.video)
        self.assertEqual(client.uploads[0][0], str(self.video))
        self.assertEqual(client.uploads[0][1], "bucket")
        self.assertEqual(client.uploads[0][2], key)
        self.assertEqual(client.presigns[0][0], "get_object")
        self.assertEqual(client.presigns[0][1], {"Bucket": "bucket", "Key": key})
        self.assertEqual(client.presigns[0][2], 120)

    def test_s3_defaults_without_endpoint(self):
        with env(
            S3_ACCESS_KEY_ID="ak",
            S3_SECRET_ACCESS_KEY="sk",
            S3_BUCKET="bucket",
        ), mock.patch.dict(sys.modules, fake_aws_modules()):
            uploader = S3Uploader()
            uploader.upload(self.video)

        client = FakeS3Client.instances[-1]
        self.assertNotIn("endpoint_url", client.kwargs)
        self.assertNotIn("region_name", client.kwargs)
        self.assertNotIn("config", client.kwargs)
        self.assertEqual(client.uploads[0][2], expected_key("capsule-cinema/refs/", self.video))
        self.assertEqual(client.presigns[0][2], 86400)

    def test_s3_missing_env_and_missing_sdk(self):
        with env():
            with self.assertRaises(MediaUploadError) as ctx:
                S3Uploader()
        message = str(ctx.exception)
        self.assertIn("S3_ACCESS_KEY_ID", message)
        self.assertIn("S3_SECRET_ACCESS_KEY", message)
        self.assertIn("S3_BUCKET", message)

        with env(
            S3_ACCESS_KEY_ID="ak", S3_SECRET_ACCESS_KEY="sk", S3_BUCKET="bucket"
        ), mock.patch.dict(
            sys.modules, {"boto3": None, "botocore": None, "botocore.config": None}
        ):
            with self.assertRaises(MediaUploadError) as ctx:
                S3Uploader()
        self.assertIn("boto3", str(ctx.exception))

    def test_s3_invalid_expires_is_clean_error(self):
        with env(
            S3_ACCESS_KEY_ID="ak",
            S3_SECRET_ACCESS_KEY="sk",
            S3_BUCKET="bucket",
            S3_URL_EXPIRES="soon",
        ), mock.patch.dict(sys.modules, fake_aws_modules()):
            with self.assertRaises(MediaUploadError) as ctx:
                S3Uploader()
        self.assertIn("S3_URL_EXPIRES", str(ctx.exception))

    # ---- OSS ------------------------------------------------------------
    def test_oss_upload_and_sign(self):
        with env(
            OSS_ACCESS_KEY_ID="ak",
            OSS_ACCESS_KEY_SECRET="sk",
            OSS_BUCKET="bucket",
            OSS_ENDPOINT="https://oss-cn-hangzhou.aliyuncs.com",
            OSS_KEY_PREFIX="refs/",
            OSS_URL_EXPIRES="300",
        ), mock.patch.dict(sys.modules, {"oss2": fake_oss_module()}):
            uploader = OssUploader()
            url = uploader.upload(self.video)

        self.assertEqual(url, "https://oss.example.com/signed")
        bucket = FakeOssBucket.instances[-1]
        self.assertEqual(bucket.auth.access_key, "ak")
        self.assertEqual(bucket.auth.secret_key, "sk")
        self.assertEqual(bucket.endpoint, "https://oss-cn-hangzhou.aliyuncs.com")
        self.assertEqual(bucket.bucket, "bucket")
        key = expected_key("refs/", self.video)
        self.assertEqual(bucket.uploads[0], (key, str(self.video)))
        self.assertEqual(bucket.signs[0], ("GET", key, 300))

    def test_oss_missing_env_and_missing_sdk(self):
        with env():
            with self.assertRaises(MediaUploadError) as ctx:
                OssUploader()
        message = str(ctx.exception)
        for name in (
            "OSS_ACCESS_KEY_ID",
            "OSS_ACCESS_KEY_SECRET",
            "OSS_BUCKET",
            "OSS_ENDPOINT",
        ):
            self.assertIn(name, message)

        with env(
            OSS_ACCESS_KEY_ID="ak",
            OSS_ACCESS_KEY_SECRET="sk",
            OSS_BUCKET="bucket",
            OSS_ENDPOINT="https://oss.example.com",
        ), mock.patch.dict(sys.modules, {"oss2": None}):
            with self.assertRaises(MediaUploadError) as ctx:
                OssUploader()
        self.assertIn("oss2", str(ctx.exception))

    # ---- GCS ------------------------------------------------------------
    def test_gcs_service_account_upload_and_signed_url(self):
        credentials = self.tmp / "sa.json"
        credentials.write_text("{}", encoding="utf-8")
        with env(
            GCS_CREDENTIALS_PATH=str(credentials),
            GCS_BUCKET="bucket",
            GCS_PROJECT_ID="project-1",
            GCS_KEY_PREFIX="refs/",
            GCS_URL_EXPIRES="300",
        ), mock.patch.dict(sys.modules, fake_google_modules()):
            uploader = GcsUploader()
            url = uploader.upload(self.video)

        self.assertEqual(url, "https://gcs.example.com/signed")
        client = FakeGcsClient.instances[-1]
        self.assertEqual(client.credentials_path, str(credentials))
        self.assertEqual(client.project, "project-1")
        bucket = FakeGcsBucket.instances[-1]
        key = expected_key("refs/", self.video)
        blob = bucket.blobs[key]
        self.assertEqual(blob.uploaded[0][0], str(self.video))
        self.assertEqual(blob.signed[0], ("v4", timedelta(seconds=300), "GET"))

    def test_gcs_adc_without_credentials_path(self):
        with env(GCS_BUCKET="bucket"), mock.patch.dict(
            sys.modules, fake_google_modules()
        ):
            uploader = GcsUploader()
            uploader.upload(self.video)

        client = FakeGcsClient.instances[-1]
        self.assertIsNone(client.credentials_path)
        self.assertIsNone(client.project)

    def test_gcs_signing_credentials_unavailable(self):
        FakeBlob.fail_signing = True
        with env(GCS_BUCKET="bucket"), mock.patch.dict(
            sys.modules, fake_google_modules()
        ):
            uploader = GcsUploader()
            with self.assertRaises(MediaUploadError) as ctx:
                uploader.upload(self.video)
        message = str(ctx.exception)
        self.assertIn("signed URL", message)
        self.assertIn("GCS_CREDENTIALS_PATH", message)
        # The upload itself happened before signing failed.
        self.assertTrue(FakeBlob.instances[-1].uploaded)

    def test_gcs_missing_env_sdk_and_bad_credentials_path(self):
        with env(), mock.patch.dict(sys.modules, fake_google_modules()):
            with self.assertRaises(MediaUploadError) as ctx:
                GcsUploader()
        self.assertIn("GCS_BUCKET", str(ctx.exception))

        with env(GCS_BUCKET="bucket"), mock.patch.dict(
            sys.modules, {"google": None, "google.cloud": None, "google.cloud.storage": None}
        ):
            with self.assertRaises(MediaUploadError) as ctx:
                GcsUploader()
        self.assertIn("google-cloud-storage", str(ctx.exception))

        with env(
            GCS_BUCKET="bucket",
            GCS_CREDENTIALS_PATH=str(self.tmp / "missing.json"),
        ), mock.patch.dict(sys.modules, fake_google_modules()):
            with self.assertRaises(MediaUploadError) as ctx:
                GcsUploader()
        self.assertIn("GCS_CREDENTIALS_PATH", str(ctx.exception))

    # ---- registration and TOS regression -------------------------------
    def test_factories_and_configured_uploader_name(self):
        self.assertEqual(
            set(reference_media._UPLOADER_FACTORIES), {"tos", "s3", "oss", "gcs"}
        )
        with env(TOS_BUCKET="bucket"):
            self.assertEqual(configured_uploader_name(), "tos")
        with env(CAPSULE_MEDIA_UPLOADER=" S3 "):
            self.assertEqual(configured_uploader_name(), "s3")
        with env(CAPSULE_MEDIA_UPLOADER="gcs"):
            self.assertEqual(configured_uploader_name(), "gcs")
        with env():
            self.assertEqual(configured_uploader_name(), "")

    def test_get_uploader_builds_s3_uploader(self):
        with env(
            CAPSULE_MEDIA_UPLOADER="s3",
            S3_ACCESS_KEY_ID="ak",
            S3_SECRET_ACCESS_KEY="sk",
            S3_BUCKET="bucket",
        ), mock.patch.dict(sys.modules, fake_aws_modules()):
            uploader = get_uploader()
        self.assertIsInstance(uploader, S3Uploader)

    def test_unknown_uploader_mentions_known_names(self):
        with env(CAPSULE_MEDIA_UPLOADER="nope"):
            with self.assertRaises(MediaUploadError) as ctx:
                get_uploader()
        message = str(ctx.exception)
        for name in ("tos", "s3", "oss", "gcs"):
            self.assertIn(name, message)

    def test_tos_uploader_behaviour_preserved(self):
        with env(
            TOS_ACCESS_KEY="ak",
            TOS_SECRET_KEY="sk",
            TOS_BUCKET="bucket",
            TOS_REGION="cn-beijing",
            TOS_ENDPOINT="tos-cn-beijing.volces.com",
            TOS_KEY_PREFIX="refs/",
            TOS_URL_EXPIRES="60",
        ), mock.patch.dict(sys.modules, {"tos": fake_tos_module()}):
            uploader = TosUploader()
            url = uploader.upload(self.video)

        self.assertEqual(url, "https://tos.example.com/signed")
        client = FakeTosClient.instances[-1]
        self.assertEqual(
            client.args,
            ("ak", "sk", "tos-cn-beijing.volces.com", "cn-beijing"),
        )
        key = expected_key("refs/", self.video)
        self.assertEqual(client.uploads[0], ("bucket", key, str(self.video)))
        self.assertEqual(client.presigns[0], ("GET", "bucket", key, 60))


if __name__ == "__main__":
    unittest.main()
