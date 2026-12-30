"""只模拟 GitHub 和 Docker 的读取，验证切换前的拒绝条件。"""
import json
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch

MODULE = runpy.run_path(str(Path(__file__).with_name('activate-main.py')))
VERIFY = MODULE['verify']


class MainReleaseTest(unittest.TestCase):
    def setUp(self):
        self.commit = '7' * 40
        self.metadata = {
            'repository': 'https://github.com/Mhenwa/gpt_image_playground',
            'ref': 'refs/heads/main', 'revision': self.commit, 'version': '1.0.0',
        }
        self.labels = {
            'org.opencontainers.image.source': self.metadata['repository'],
            'org.opencontainers.image.revision': self.commit,
            'org.opencontainers.image.version': '1.0.0',
            'cc.mhenwa.playground.ref': self.metadata['ref'],
        }
        self.remote = {'ref': 'refs/heads/main', 'object': {'sha': self.commit, 'type': 'commit'}}
        self.container = {
            'Name': '/candidate', 'Id': 'c1', 'Image': 'image1',
            'State': {'Health': {'Status': 'healthy'}}, 'Config': {'Labels': self.labels},
        }
        self.compose_image = 'image1'

    def output(self, *args):
        if args[:3] == ('docker', 'container', 'inspect'):
            return json.dumps([self.container])
        if args[:3] == ('docker', 'exec', 'c1'):
            return json.dumps(self.metadata)
        if args[0] == 'curl':
            self.assertTrue(args[-1].startswith('https://api.github.com/repos/Mhenwa/gpt_image_playground/git/ref/heads/main?'))
            return json.dumps(self.remote)
        if args[:3] == ('docker', 'image', 'inspect'):
            return self.compose_image
        self.fail('意外命令 ' + str(args))

    def test_preflight(self):
        with patch.dict(VERIFY.__globals__, {'output': self.output}):
            self.assertEqual(VERIFY('candidate', 'tag')['revision'], self.commit)
            for target, key, value in [
                (self.metadata, 'repository', 'https://github.com/CookSleep/gpt_image_playground'),
                (self.metadata, 'ref', 'refs/heads/feature/test'),
                (self.labels, 'org.opencontainers.image.revision', '9' * 40),
                (self.remote['object'], 'sha', '8' * 40),
                (self.remote, 'ref', 'refs/heads/feature/test'),
                (self.container, 'Name', '/gpt-image-playground'),
                (self.container['State']['Health'], 'Status', 'unhealthy'),
            ]:
                with self.subTest(field=key), patch.dict(target, {key: value}), self.assertRaises(RuntimeError):
                    VERIFY('candidate', 'tag')
            self.compose_image = 'image2'
            with self.assertRaises(RuntimeError):
                VERIFY('candidate', 'tag')

    def test_unreachable_main(self):
        def offline(*args):
            if args[0] == 'curl':
                raise TimeoutError('GitHub 请求超时')
            return self.output(*args)

        with patch.dict(VERIFY.__globals__, {'output': offline}), self.assertRaises(TimeoutError):
            VERIFY('candidate')


if __name__ == '__main__':
    unittest.main()
