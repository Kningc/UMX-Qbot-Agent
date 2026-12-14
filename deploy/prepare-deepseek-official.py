#!/usr/bin/env python3
"""Validate an official key and stage configuration; never activate or restart."""
import argparse
import getpass
import json
import os
import pathlib
import re
import tempfile
import urllib.error
import urllib.request


def prepare(manifest, env_text, key):
    entries = [p for p in manifest['plugins'] if
               p.get('specifier') in ('@umx-bot/plugin-ai-agent', '@qq-bot/plugin-ai-agent') or
               p.get('specifier', '').endswith('/qbot-agent/current/dist/index.js')]
    if len(entries) != 1:
        raise ValueError('Expected exactly one AI agent plugin')
    if not re.fullmatch(r'sk-[A-Za-z0-9_-]+', key):
        raise ValueError('Invalid API key format')
    entry = entries[0]
    entry.setdefault('config', {}).update(
        baseURL='https://api.deepseek.com/v1', model='deepseek-flash',
        spontaneousModel='deepseek-flash', proxyUrl='')
    entry.setdefault('secrets', {})['apiKey'] = 'DEEPSEEK_API_KEY'
    lines = [line for line in env_text.splitlines() if not re.match(
        r'^\s*(?:export\s+)?DEEPSEEK_API_KEY\s*=', line)]
    return manifest, '\n'.join(lines) + '\nDEEPSEEK_API_KEY=' + key + '\n'


def verify(key):
    # Direct HTTPS, without inheriting proxy environment variables.
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request(path, payload=None):
        req = urllib.request.Request(
            'https://api.deepseek.com/v1/' + path,
            data=None if payload is None else json.dumps(payload).encode(),
            headers={'Authorization': 'Bearer ' + key,
                     'Content-Type': 'application/json'})
        with client.open(req, timeout=60) as response:
            return json.load(response)

    models = request('models')
    if 'deepseek-flash' not in [m['id'] for m in models.get('data', [])]:
        raise ValueError('deepseek-flash is not available to this key')
    base = dict(model='deepseek-flash', store=False, max_output_tokens=128,
                reasoning={'effort': 'none'})
    prompt = [{'role': 'user', 'content': 'Call migration_ping once.'}]
    tools = [{'type': 'function', 'name': 'migration_ping',
              'description': 'Return OK to verify tool calling.',
              'parameters': {'type': 'object', 'properties': {},
                             'required': [], 'additionalProperties': False}}]
    first = request('responses', dict(base, input=prompt, tools=tools,
                                    tool_choice={'type': 'function', 'name': 'migration_ping'}))
    calls = [x for x in first.get('output', []) if x.get('type') == 'function_call']
    if len(calls) != 1 or calls[0].get('name') != 'migration_ping':
        raise ValueError('Responses tool-call verification failed')
    history = prompt + first['output'] + [dict(
        type='function_call_output', call_id=calls[0]['call_id'], output='OK')]
    final = request('responses', dict(base, input=history, tools=tools, tool_choice='none'))
    if final.get('status') != 'completed' or not any(
        c.get('type') == 'output_text' and c.get('text', '').strip()
        for item in final.get('output', []) for c in item.get('content', [])):
        raise ValueError('Responses tool-result verification failed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bot-root', default='/home/kningc/apps/qq-bot')
    args = parser.parse_args()
    shared = pathlib.Path(args.bot_root) / 'shared'
    # Keep secrets off argv, command history, logs, and the chat transcript.
    key = getpass.getpass('DeepSeek official API key (hidden): ').strip()
    manifest, env_text = prepare(json.loads((shared / 'plugins.json').read_text()),
                                 (shared / '.env').read_text(), key)
    print('Checking model access and a two-request Responses tool round trip...')
    verify(key)
    os.umask(0o077)
    stage = pathlib.Path(tempfile.mkdtemp(prefix='deepseek-official-', dir=shared))
    (stage / 'plugins.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + '\n')
    (stage / '.env').write_text(env_text)
    print('Validation passed. Private staged configuration:', stage)
    print('Active configuration and services have not been changed.')


if __name__ == '__main__':
    try:
        main()
    except urllib.error.HTTPError as exc:
        raise SystemExit('Official API validation failed: HTTP ' + str(exc.code))
    except (ValueError, OSError, KeyError, EOFError) as exc:
        # Do not emit exceptions that could contain credentials or API responses.
        raise SystemExit('Preparation failed (' + type(exc).__name__ + '); nothing activated.')
