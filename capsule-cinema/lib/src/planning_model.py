"""Protocol-aware planning model configuration and plain chat helper.

The planner used to be OpenAI-compatible only. The panel now lets the user pick
OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, Google Gemini,
Azure OpenAI or Ollama/LM Studio. ``build_agno_model`` returns the matching Agno
model class for the agent workflows; ``chat_completion`` is a thin REST helper
for the few tools that call the planning model directly.
"""

from __future__ import annotations

import json
import os
from typing import Any, Iterable, Optional

import requests


PROTOCOL_ALIASES = {
    'openai': 'openai',
    'openai-chat': 'openai',
    'chat': 'openai',
    'openai-compatible': 'openai',
    'openai-responses': 'openai-responses',
    'responses': 'openai-responses',
    'anthropic': 'anthropic',
    'claude': 'anthropic',
    'gemini': 'gemini',
    'google': 'gemini',
    'azure': 'azure',
    'azure-openai': 'azure',
    'ollama': 'ollama',
    'local': 'ollama',
}

DEFAULT_BASE_URLS = {
    'openai': 'https://api.openai.com/v1',
    'openai-responses': 'https://api.openai.com/v1',
    'anthropic': 'https://api.anthropic.com/v1',
    'gemini': 'https://generativelanguage.googleapis.com',
    'azure': '',
    'ollama': 'http://localhost:11434/v1',
}


def normalize_protocol(value: Optional[str]) -> str:
    name = str(value or '').strip().lower()
    return PROTOCOL_ALIASES.get(name, name or 'openai')


def get_planning_config() -> dict[str, Any]:
    protocol = normalize_protocol(os.getenv('CREW_PROTOCOL'))
    if protocol not in DEFAULT_BASE_URLS:
        protocol = 'openai'
    api_key = (os.getenv('CREW_API_KEY') or '').strip()
    base_url = (os.getenv('CREW_BASE_URL') or '').strip() or DEFAULT_BASE_URLS.get(protocol, '')
    model = (os.getenv('CREW_MODEL_NAME') or '').strip()
    api_version = (os.getenv('CREW_API_VERSION') or '').strip() or '2024-10-21'
    return {
        'protocol': protocol,
        'api_key': api_key,
        'base_url': base_url.rstrip('/') if base_url else '',
        'model': model,
        'api_version': api_version,
    }


def planning_configured() -> bool:
    config = get_planning_config()
    local = config['base_url'].startswith(('http://localhost', 'http://127.0.0.1', 'http://[::1]'))
    key_required = config['protocol'] not in {'ollama'} and not local
    return bool(config['model'] and config['base_url'] and (config['api_key'] or not key_required))


def build_agno_model():
    """Return the Agno model instance for the selected planning protocol."""
    config = get_planning_config()
    protocol = config['protocol']
    model = config['model']
    api_key = config['api_key']
    base_url = config['base_url']
    api_version = config['api_version']
    if not model:
        raise ValueError('CREW_MODEL_NAME is not configured; choose a planning model in the panel')
    if protocol != 'ollama' and not api_key and protocol != 'azure':
        raise ValueError('CREW_API_KEY is not configured for the selected planning protocol')
    if protocol == 'azure' and not base_url:
        raise ValueError('CREW_BASE_URL must be the Azure OpenAI endpoint')

    if protocol == 'openai-responses':
        from agno.models.openai import OpenAIResponses

        return OpenAIResponses(id=model, api_key=api_key, base_url=base_url)
    if protocol == 'anthropic':
        from agno.models.anthropic import Claude

        params = {'base_url': base_url} if base_url else None
        return Claude(id=model, api_key=api_key, client_params=params)
    if protocol == 'gemini':
        from agno.models.google import Gemini

        params = {'http_options': {'base_url': base_url}} if base_url else None
        return Gemini(id=model, api_key=api_key, client_params=params)
    if protocol == 'azure':
        from agno.models.azure.openai_chat import AzureOpenAI

        return AzureOpenAI(
            id=model,
            api_key=api_key,
            azure_endpoint=base_url,
            api_version=api_version,
        )
    from agno.models.openai import OpenAIChat

    if protocol == 'ollama' and not api_key:
        api_key = 'ollama'
    return OpenAIChat(id=model, api_key=api_key, base_url=base_url)


def _message_text(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict):
                text = item.get('text')
                if isinstance(text, str):
                    parts.append(text)
        return ''.join(parts)
    if content is None:
        return ''
    return str(content)


def _split_system(messages: Iterable[dict[str, Any]]) -> tuple[list[str], list[dict[str, str]]]:
    system: list[str] = []
    rest: list[dict[str, str]] = []
    for message in messages:
        role = str(message.get('role') or 'user')
        text = _message_text(message.get('content'))
        if role in {'system', 'developer'}:
            system.append(text)
        else:
            rest.append({'role': role, 'content': text})
    return system, rest


def _extract_openai_content(payload: dict[str, Any]) -> str:
    choices = payload.get('choices') or []
    if not choices:
        raise RuntimeError('provider returned no choices')
    message = choices[0].get('message') or {}
    return _message_text(message.get('content'))


def _extract_responses_text(payload: dict[str, Any]) -> str:
    text = payload.get('output_text')
    if isinstance(text, str) and text:
        return text
    parts: list[str] = []
    for item in payload.get('output') or []:
        if not isinstance(item, dict):
            continue
        content = item.get('content')
        if isinstance(content, list):
            for block in content:
                if isinstance(block, dict):
                    value = block.get('text') or block.get('output_text')
                    if isinstance(value, str):
                        parts.append(value)
        elif isinstance(content, str):
            parts.append(content)
    return ''.join(parts)


def _extract_gemini_text(payload: dict[str, Any]) -> str:
    parts: list[str] = []
    for candidate in payload.get('candidates') or []:
        content = (candidate or {}).get('content') or {}
        for part in content.get('parts') or []:
            if isinstance(part, dict) and isinstance(part.get('text'), str):
                parts.append(part['text'])
    return ''.join(parts)


def _raise_for_status(response: requests.Response, protocol: str) -> None:
    if response.status_code < 400:
        return
    try:
        detail = response.text[:500]
    except Exception:  # noqa: BLE001
        detail = ''
    raise RuntimeError(f'{protocol} request failed: HTTP {response.status_code}: {detail}')


def chat_completion(
    messages: list[dict[str, Any]],
    *,
    temperature: float = 0.3,
    max_tokens: Optional[int] = 4096,
    response_format: Optional[dict[str, Any]] = None,
    timeout: float = 60,
) -> str:
    """Call the configured planning model and return its text answer."""
    config = get_planning_config()
    protocol = config['protocol']
    base_url = config['base_url']
    model = config['model']
    api_key = config['api_key']
    api_version = config['api_version']
    if not model:
        raise ValueError('CREW_MODEL_NAME is not configured')
    if not base_url:
        raise ValueError('CREW_BASE_URL is not configured')

    wants_json = bool(response_format and response_format.get('type') in {'json_object', 'json_schema'})
    headers = {'Content-Type': 'application/json'}
    body: dict[str, Any] = {}

    if protocol in {'openai', 'ollama'}:
        if api_key:
            headers['Authorization'] = f'Bearer {api_key}'
        body = {
            'model': model,
            'messages': messages,
            'temperature': temperature,
        }
        if max_tokens is not None:
            body['max_tokens'] = int(max_tokens)
        if response_format:
            body['response_format'] = response_format
        url = f'{base_url}/chat/completions'
        response = requests.post(url, headers=headers, json=body, timeout=timeout)
        _raise_for_status(response, protocol)
        return _extract_openai_content(response.json())

    if protocol == 'azure':
        headers['api-key'] = api_key
        body = {
            'messages': messages,
            'temperature': temperature,
        }
        if max_tokens is not None:
            body['max_tokens'] = int(max_tokens)
        if response_format:
            body['response_format'] = response_format
        url = f'{base_url}/openai/deployments/{model}/chat/completions?api-version={api_version}'
        response = requests.post(url, headers=headers, json=body, timeout=timeout)
        _raise_for_status(response, protocol)
        return _extract_openai_content(response.json())

    if protocol == 'openai-responses':
        headers['Authorization'] = f'Bearer {api_key}'
        body = {
            'model': model,
            'input': messages,
        }
        if temperature is not None:
            body['temperature'] = temperature
        if max_tokens is not None:
            body['max_output_tokens'] = int(max_tokens)
        if wants_json:
            body['text'] = {'format': {'type': 'json_object'}}
        url = f'{base_url}/responses'
        response = requests.post(url, headers=headers, json=body, timeout=timeout)
        _raise_for_status(response, protocol)
        return _extract_responses_text(response.json())

    if protocol == 'anthropic':
        headers['x-api-key'] = api_key
        headers['anthropic-version'] = '2023-06-01'
        system, rest = _split_system(messages)
        # Anthropic requires alternating roles; merge consecutive messages.
        merged: list[dict[str, str]] = []
        for message in rest:
            if merged and merged[-1]['role'] == message['role']:
                merged[-1]['content'] += '\n' + message['content']
            else:
                merged.append(dict(message))
        body = {
            'model': model,
            'max_tokens': int(max_tokens or 4096),
            'messages': merged or [{'role': 'user', 'content': ''}],
            'temperature': temperature,
        }
        if system:
            body['system'] = '\n'.join(system)
        url = f'{base_url}/messages'
        response = requests.post(url, headers=headers, json=body, timeout=timeout)
        _raise_for_status(response, protocol)
        payload = response.json()
        return ''.join(str(block.get('text') or '') for block in payload.get('content') or [] if isinstance(block, dict))

    if protocol == 'gemini':
        headers['x-goog-api-key'] = api_key
        system, rest = _split_system(messages)
        contents = []
        for message in rest:
            role = 'model' if message['role'] == 'assistant' else 'user'
            contents.append({'role': role, 'parts': [{'text': message['content']}]})
        body = {'contents': contents or [{'role': 'user', 'parts': [{'text': ''}]}]}
        if system:
            body['systemInstruction'] = {'parts': [{'text': '\n'.join(system)}]}
        generation_config: dict[str, Any] = {'temperature': temperature}
        if max_tokens is not None:
            generation_config['maxOutputTokens'] = int(max_tokens)
        if wants_json:
            generation_config['responseMimeType'] = 'application/json'
        body['generationConfig'] = generation_config
        url = f'{base_url}/v1beta/models/{model}:generateContent'
        response = requests.post(url, headers=headers, json=body, timeout=timeout)
        _raise_for_status(response, protocol)
        return _extract_gemini_text(response.json())

    raise ValueError(f'Unsupported planning protocol: {protocol}')


def planning_debug_summary() -> str:
    """Return a secret-free summary for logs."""
    config = get_planning_config()
    return json.dumps({
        'protocol': config['protocol'],
        'base_url': config['base_url'],
        'model': config['model'],
        'api_key_set': bool(config['api_key']),
        'api_version': config['api_version'] if config['protocol'] == 'azure' else '',
    }, ensure_ascii=False)
