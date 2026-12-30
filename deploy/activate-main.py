#!/usr/bin/env python3
"""在服务器上检查候选容器的发布来源，使用 --activate 时仅切换 playground。"""
import argparse
import json
import subprocess
import time
from pathlib import Path

REPO = 'Mhenwa/gpt_image_playground'
REF = 'refs/heads/main'
APP = Path('/opt/gpt-image-playground')


def output(*args):
    return subprocess.check_output(args, timeout=30).decode().strip()


def verify(candidate, configured_image=None):
    info = json.loads(output('docker', 'container', 'inspect', candidate))[0]
    if info['Name'] == '/gpt-image-playground' or info['State']['Health']['Status'] != 'healthy':
        raise RuntimeError('需要独立且健康的候选容器')
    labels = info['Config']['Labels']
    manifest = json.loads(output('docker', 'exec', info['Id'], 'cat', '/opt/mhenwa-release.json'))
    source = 'https://github.com/' + REPO
    if manifest['repository'] != source or manifest['ref'] != REF:
        raise RuntimeError('构建来源不是 Mhenwa/main')
    for key, value in {
        'org.opencontainers.image.source': source,
        'org.opencontainers.image.revision': manifest['revision'],
        'org.opencontainers.image.version': manifest['version'],
        'cc.mhenwa.playground.ref': REF,
    }.items():
        if not value or labels.get(key) != value:
            raise RuntimeError('镜像标签与构建记录不一致 ' + key)

    # 使用独立请求避免中间缓存返回上一次发布的分支指针。读取失败时终止切换。
    url = 'https://api.github.com/repos/' + REPO + '/git/ref/heads/main?check=' + str(int(time.time() * 1000))
    remote = json.loads(output('curl', '-q', '-fsS', '--max-time', '15', '-H', 'Cache-Control: no-cache', url))
    if remote['ref'] != REF or remote['object']['type'] != 'commit' or remote['object']['sha'] != manifest['revision']:
        raise RuntimeError('候选提交已偏离 Mhenwa/main，请重新构建和验证')
    if configured_image:
        image = output('docker', 'image', 'inspect', '-f', '{{.Id}}', configured_image)
        if image != info['Image']:
            raise RuntimeError('Compose 指向的镜像与已验证候选容器不同')
    return {'revision': manifest['revision'], 'ref': REF, 'image': info['Image'], 'repository': source}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('candidate', help='已完成测试的候选容器名或 ID')
    parser.add_argument('--activate', action='store_true', help='校验后使用当前 Compose 文件切换生产服务')
    args = parser.parse_args()
    image = None
    if args.activate:
        if Path.cwd().resolve() != APP:
            parser.error('切换生产服务需在 ' + str(APP) + ' 下执行')
        config = json.loads(output('docker', 'compose', 'config', '--format', 'json'))
        image = config['services']['playground']['image']
        if not image:
            parser.error('Compose 未指定 playground 镜像')
    receipt = verify(args.candidate, image)
    print(json.dumps(receipt), flush=True)
    if args.activate:
        subprocess.check_call(['docker', 'compose', 'up', '-d', '--no-deps', '--pull', 'never', '--force-recreate', 'playground'])
        if output('docker', 'inspect', '-f', '{{.Image}}', 'gpt-image-playground') != receipt['image']:
            raise RuntimeError('运行镜像与已验证镜像不一致')
