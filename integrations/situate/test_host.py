import importlib.util
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import runpy
import base64
import hashlib

ROOT=Path(__file__).resolve().parent
def module(name,file):
    spec=importlib.util.spec_from_file_location(name,ROOT/file);value=importlib.util.module_from_spec(spec);spec.loader.exec_module(value);return value
host=module('host','native-host.py')
sync=module('sync','sync-frank.py')
class HostTests(unittest.TestCase):
    def test_private_status_only_and_file_guards(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'status.json'
            path.write_text(json.dumps({'version':1,'modes':[],'secret':'SYNTHETIC_PRIVATE'}));path.chmod(0o600)
            self.assertNotIn('secret',host.read_status(path))
            path.chmod(0o644)
            with self.assertRaises(ValueError):host.read_status(path)
            path.chmod(0o600);link=Path(root)/'link';link.symlink_to(path)
            with self.assertRaises(OSError):host.read_status(link)
            path.write_text(' '*512001)
            with self.assertRaises(ValueError):host.read_status(path)
    def test_frank_exports_only_numeric_thread_ids(self):
        with tempfile.TemporaryDirectory() as root:
            path=Path(root)/'sessions.json'
            path.write_text(json.dumps({'123456789012345678':{'sessionId':'SYNTHETIC_PRIVATE','prompt':'NEVER_TRANSFER'},'not-a-thread':{}}))
            result=subprocess.run([sys.executable,'-c',sync.REMOTE,str(path)],capture_output=True,text=True,check=True)
            self.assertEqual(sync.validate(json.loads(result.stdout)),{'version':1,'threads':['123456789012345678']})
            self.assertNotIn('PRIVATE',result.stdout)
            path.write_text(result.stdout);path.chmod(0o600)
            self.assertEqual(host.with_frank({'version':1},path)['frankThreads'],['123456789012345678'])
            path.chmod(0o644);self.assertNotIn('frankThreads',host.with_frank({'version':1},path))
    def test_multiple_frank_instances_merge_without_transferring_contents(self):
        with tempfile.TemporaryDirectory() as root:
            paths=[Path(root)/name for name in ['first.json','second.json']]
            paths[0].write_text(json.dumps({'123456789012345678':{'prompt':'PRIVATE_ONE'}}))
            paths[1].write_text(json.dumps({'123456789012345678':{},'223456789012345678':{'prompt':'PRIVATE_TWO'}}))
            result=subprocess.run([sys.executable,'-c',sync.REMOTE,*map(str,paths)],capture_output=True,text=True,check=True)
            self.assertEqual(sync.validate(json.loads(result.stdout))['threads'],['123456789012345678','223456789012345678'])
            self.assertNotIn('PRIVATE',result.stdout)
            paths[1].unlink()
            result=subprocess.run([sys.executable,'-c',sync.REMOTE,*map(str,paths)],capture_output=True,text=True)
            self.assertNotEqual(result.returncode,0)
            self.assertEqual(result.stdout,'')
    def test_balance_installs_the_bundled_public_identity(self):
        key=json.loads((ROOT/'chrome/manifest.json').read_text())['key']
        digest=hashlib.sha256(base64.b64decode(key)).digest()[:16]
        identity=''.join(chr(97+n) for byte in digest for n in (byte>>4,byte&15))
        source=(ROOT.parents[1]/'src-tauri/src/situate.rs').read_text()
        self.assertIn(f'const EXTENSION_ID: &str = "{identity}";',source)
    def test_frank_refresh_runs_only_when_configured_and_throttled(self):
        with tempfile.TemporaryDirectory() as root, patch.object(host.subprocess,'Popen') as popen:
            root=Path(root)
            self.assertFalse(host.refresh_frank(root,1000))
            (root/'sync-frank.py').write_text('');config=root/'frank-sync.json'
            config.write_text(json.dumps({'host':'frank','sessions':['/state/sessions.json']}));config.chmod(0o644)
            self.assertFalse(host.refresh_frank(root,1000))
            config.chmod(0o600)
            self.assertTrue(host.refresh_frank(root,1000))
            self.assertEqual(popen.call_args.args[0][-2:],['--config',str(config)])
            self.assertFalse(host.refresh_frank(root,1029))
            self.assertTrue(host.refresh_frank(root,1031))
            self.assertEqual(popen.call_count,2)
    def test_status_requests_refresh_only_from_discord(self):
        with patch.object(host,'refresh_frank') as refresh, patch.object(host,'read_status',return_value={'version':1}):
            for message,expected in [({'type':'status'},0),({'type':'status','discord':True},1)]:
                raw=json.dumps(message).encode()
                with patch.object(sys,'stdin',type('S',(),{'buffer':__import__('io').BytesIO(struct.pack('=I',len(raw))+raw)})()), patch.object(sys,'stdout',type('S',(),{'buffer':__import__('io').BytesIO()})()):
                    host.main()
                self.assertEqual(refresh.call_count,expected)
    def test_invalid_ids_and_requests_rejected(self):
        for threads in [['bad'],['1; exit'],[{}]]:
            with self.assertRaises(ValueError):sync.validate({'version':1,'threads':threads})
        message=json.dumps({'type':'grant','mode':'touch-grass'}).encode()
        result=subprocess.run([sys.executable,str(ROOT/'native-host.py')],input=struct.pack('=I',len(message))+message,capture_output=True,check=True)
        self.assertIn('error',json.loads(result.stdout[4:]))
        result=subprocess.run([sys.executable,str(ROOT/'native-host.py')],input=struct.pack('=I',1025),capture_output=True,check=True)
        self.assertEqual(result.stdout,b'')
if __name__=='__main__':unittest.main()
