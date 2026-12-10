#!/usr/bin/env python3
"""Test the plugin inside an actual CPA process, using only local mock upstreams."""
import argparse
from collections import Counter, defaultdict
import contextlib
import csv
from datetime import datetime, timedelta, timezone
import io
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

parser=argparse.ArgumentParser()
parser.add_argument('cpa')
parser.add_argument('library')
parser.add_argument('--panel')
parser.add_argument('--no-official-queue', action='store_true', help='Verify the plugin also records usage with the CPA queue disabled')
parser.add_argument('--keep',help='Use this working directory and keep the test server running for browser checks')
args=parser.parse_args()

class Upstream(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_GET(self):
        body=json.dumps({'models':[]}).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(body)
    def do_POST(self):
        data=json.loads(self.rfile.read(int(self.headers.get('Content-Length','0'))) or '{}')
        if 'forced-failure' in json.dumps(data):
            body=json.dumps({'error':{'code':400,'message':'Synthetic bad request','status':'INVALID_ARGUMENT'}}).encode()
            self.send_response(400);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body);return
        if 'generateContent' in self.path or 'streamGenerateContent' in self.path:
            result={'candidates':[{'content':{'role':'model','parts':[{'text':'Local Gemini integration test'}]},'finishReason':'STOP'}], 'modelVersion':'gemini-2.5-flash','usageMetadata':{'promptTokenCount':100,'candidatesTokenCount':50,'thoughtsTokenCount':20,'cachedContentTokenCount':30,'totalTokenCount':170}}
            if 'streamGenerateContent' in self.path:
                body=('data: '+json.dumps(result)+'\n\n').encode();content_type='text/event-stream'
            else: body=json.dumps(result).encode();content_type='application/json'
        elif 'responses' in self.path:
            result={'id':'resp_local_test','object':'response','created_at':1796518800,'status':'completed','model':'gpt-5-codex','output':[{'type':'message','id':'msg_local','status':'completed','role':'assistant','content':[{'type':'output_text','text':'Local Codex integration test','annotations':[]}]}], 'usage':{'input_tokens':100,'output_tokens':50,'total_tokens':150,'input_tokens_details':{'cached_tokens':30},'output_tokens_details':{'reasoning_tokens':20}}}
            body=('event: response.completed\ndata: '+json.dumps({'type':'response.completed','response':result})+'\n\n').encode();content_type='text/event-stream'
        else:
            body=json.dumps({'id':'chat_local','object':'chat.completion','model':data.get('model','test'),'choices':[{'index':0,'message':{'role':'assistant','content':'Local test'},'finish_reason':'stop'}],'usage':{'prompt_tokens':100,'completion_tokens':50,'total_tokens':150}}).encode();content_type='application/json'
        self.send_response(200);self.send_header('Content-Type',content_type);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)

upstream=ThreadingHTTPServer(('127.0.0.1',0),Upstream)
threading.Thread(target=upstream.serve_forever,daemon=True).start()
sock=socket.socket();sock.bind(('127.0.0.1',0));port=sock.getsockname()[1];sock.close()
temp=contextlib.nullcontext(args.keep) if args.keep else tempfile.TemporaryDirectory(prefix='cpa-host-test-')

with temp as directory:
    root=Path(directory).resolve();root.mkdir(parents=True,exist_ok=True)
    plugins=root/'plugins';plugins.mkdir(exist_ok=True)
    shutil.copy2(Path(args.library).resolve(),plugins/Path(args.library).name)
    key='test-management-'+secrets.token_hex(16)
    keys=['sk-local-test-one-'+secrets.token_hex(8),'sk-local-test-two-'+secrets.token_hex(8),'sk-local-unused-'+secrets.token_hex(8)]
    up=f'http://127.0.0.1:{upstream.server_port}'
    # All credentials in this fixture are synthetic and all inference stays on loopback.
    config=f'''config-version: 8
server:
  host: 127.0.0.1
  port: {port}
  kv-store:
    disabled: true
management:
  secret-key: {key}
  disable-auto-update-panel: true
oauth:
  auth-dir: {json.dumps(str(root/'auths'))}
observability:
  usage:
    usage-statistics-enabled: {'false' if args.no_official_queue else 'true'}
    redis-usage-queue-retention-seconds: 3600
access:
  api-keys: {json.dumps(keys)}
api-keys:
  codex:
    - name: local-codex
      base-url: {up}
      models:
        - name: gpt-5-codex
          alias: codex-test
      keys:
        - api-key: local-upstream-codex
  gemini:
    - name: local-gemini
      base-url: {up}
      models:
        - name: gemini-2.5-flash
          alias: gemini-test
      keys:
        - api-key: local-upstream-gemini
plugins:
  enabled: true
  dir: {json.dumps(str(plugins))}
  configs:
    client-usage:
      enabled: true
      database_path: {json.dumps(str(root/'usage.sqlite'))}
      timezone: Asia/Shanghai
'''
    path=root/'config.yaml';path.write_text(config);path.chmod(0o600)
    static=root/'static';static.mkdir(exist_ok=True)
    if args.panel:shutil.copy2(Path(args.panel).resolve(),static/'management.html')
    env={**os.environ,'MANAGEMENT_STATIC_PATH':str(static),'NO_PROXY':'127.0.0.1,localhost','no_proxy':'127.0.0.1,localhost'}
    log=(root/'cpa.log').open('w')
    proc=subprocess.Popen([str(Path(args.cpa).resolve()),'--config',str(path),'--local-model'],cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT)
    base=f'http://127.0.0.1:{port}'
    def http(path,body=None,token=key,method=None):
        headers={'Content-Type':'application/json'}
        if token:headers['Authorization']='Bearer '+token
        data=None if body is None else json.dumps(body).encode()
        try:
            with urlopen(Request(base+path,data,headers,method=method),timeout=20) as r:return r.status,r.read()
        except HTTPError as e:return e.code,e.read()
    try:
        for _ in range(120):
            if proc.poll() is not None:raise RuntimeError('CPA exited; inspect '+str(root/'cpa.log'))
            try:
                status,_=http('/v0/management/plugins/client-usage/health')
                if status==200:break
            except OSError:pass
            time.sleep(.1)
        else:raise RuntimeError('plugin did not become ready')
        for endpoint,body in [('health',None),('report',None),('events',None),('export',None),('report?section=quality',None),('keys/sync',{}),('keys/names/fill',{}),('accounts/sync',{}),('data/clear',{'confirm':'clear-history'})]:
            for credential in ('', 'synthetic-invalid-management', keys[0]):
                assert http('/v0/management/plugins/client-usage/'+endpoint,body,token=credential)[0]==401, endpoint
                # CPA bans consecutive authentication failures; a valid health check resets the test IP.
                assert http('/v0/management/plugins/client-usage/health')[0]==200
        print('PASS: all read, export, metadata and clear endpoints reject anonymous/wrong-key access',flush=True)
        status,shell=http('/v0/resource/plugins/client-usage/dashboard',token='');assert status==200 and keys[0].encode() not in shell
        status,raw=http('/v8/management/plugins');assert status==200 and b'client-usage' in raw
        status,_=http('/v0/management/plugins/client-usage/keys/sync',{'keys':[{'key':keys[0],'name':'超超'},{'key':keys[1],'name':'倚倚'},{'key':keys[2],'name':'凯凯'}]});assert status==200
        for token,model in [(keys[0],'codex-test'),(keys[0],'gemini-test'),(keys[1],'codex-test')]:
            status,body=http('/v1/chat/completions',{'model':model,'messages':[{'role':'user','content':'integration test'}],'stream':False},token)
            if status!=200:raise RuntimeError(f'inference {model} failed: {status} '+body[:200].decode(errors='replace'))
        for _ in range(60):
            status,body=http('/v0/management/plugins/client-usage/report')
            report=json.loads(body)
            if report.get('totals',{}).get('calls',0)>=3:break
            time.sleep(.1)
        assert report['totals']['calls']==3 and report['totals']['total']==470,report
        assert {g['id'] for g in report['providers']}=={'codex','gemini'},report['providers']
        assert len(report['clients'])==3
        named={g['name']:g for g in report['clients']}
        assert named['超超']['total']==320 and named['倚倚']['total']==150 and named['凯凯']['calls']==0
        assert http('/v0/management/plugins/client-usage/accounts/sync',{})[0]==200
        for model in ['codex-test','gemini-test']:
            status,body=http('/v1/chat/completions',{'model':model,'messages':[{'role':'user','content':'stream test'}],'stream':True},keys[0])
            assert status==200 and b'data:' in body,(model,status)
        status,_=http('/v1/chat/completions',{'model':'gemini-test','messages':[{'role':'user','content':'forced-failure'}],'stream':False},keys[0])
        assert status==400,status
        for _ in range(60):
            _,body=http('/v0/management/plugins/client-usage/report');report=json.loads(body)
            if report['totals']['calls']>=6:break
            time.sleep(.1)
        assert report['totals']['calls']==6 and report['totals']['total']==790 and report['totals']['failures']==1 and report['totals']['missing_usage']==1,report['totals']
        status,body=http('/v0/management/plugins/client-usage/report?section=quality')
        quality=json.loads(body)
        assert status==200 and report['totals']['avg_latency_ms']>0,quality
        assert sum(group['calls'] for group in quality['failures'])==1,quality
        client=next(row['id'] for row in report['clients'] if row['name']=='超超')
        status,body=http('/v0/management/plugins/client-usage/report?section=client_models&client='+client)
        models=json.loads(body)
        assert status==200 and {row['provider']:row['total'] for row in models}=={'codex':300,'gemini':340},models
        # Read the isolated CPA queue once. Compare each token field against
        # the plugin's daily rollups, without matching or storing execution IDs.
        status, queue_body = http('/v8/management/observability/usage/queue?count=100')
        assert status == 200
        queued = json.loads(queue_body)
        status, day_body = http('/v0/management/plugins/client-usage/events?limit=100')
        assert status == 200
        rows = json.loads(day_body)['items']
        assert sum(row['calls'] for row in rows) == 6
        assert len(rows) < 6 and all('id' not in row for row in rows)
        token_fields = {
            'input_tokens': ('input', '输入 Token'), 'output_tokens': ('output', '输出 Token'),
            'reasoning_tokens': ('reasoning', '推理 Token'), 'cache_read_tokens': ('cache_read', '缓存读取 Token'),
            'cache_creation_tokens': ('cache_write', '缓存创建 Token'), 'total_tokens': ('total', '总 Token'),
        }
        scope = [(row['day'], row['client'], row['provider'], row['model']) for row in rows]
        assert len(set(scope)) == len(scope)
        status, csv_body = http('/v0/management/plugins/client-usage/export')
        assert status == 200
        exported = list(csv.DictReader(io.StringIO(csv_body.decode('utf-8-sig'))))
        assert len(exported) == len(rows)
        for row, output in zip(rows, exported):
            for field, label in [('day','日期'), ('client','客户端备注'), ('masked','脱敏 Key'),
                                 ('provider','供应商'), ('model','模型'), ('account','账号')]:
                assert row[field] == output[label], label
            for field, label in [*token_fields.values(), ('calls','用量记录'), ('failures','失败记录'),
                                 ('missing_usage','用量缺失记录'), ('incomplete_usage','用量不完整记录'),
                                 ('uncertain_cache_read','缓存读取待核对记录')]:
                assert row[field] == int(output[label]), label
            for field, label in [('avg_latency_ms','平均耗时 ms'), ('avg_ttft_ms','流式平均首字延迟 ms')]:
                value = row[field]
                assert output[label] == ('' if value is None else f'{value:.6f}'), label
        if args.no_official_queue:
            assert queued == []
        else:
            assert len(queued) == 6
            # Compare each client/provider/model/day, so swapped assignments cannot
            # cancel out in the overall total. This fixture has one account per provider.
            expected = defaultdict(Counter)
            labels = dict(zip(keys, ['超超', '倚倚', '凯凯']))
            shanghai = timezone(timedelta(hours=8))
            for record in queued:
                day = datetime.fromisoformat(record['timestamp'].replace('Z','+00:00')).astimezone(shanghai).date()
                bucket = expected[(day.isoformat(), labels[record['api_key']], record['provider'], record['model'])]
                bucket['calls'] += 1
                bucket['failures'] += record['failed']
                for source, (field, _) in token_fields.items():
                    bucket[field] += record['tokens'][source]
            assert set(expected) == set(scope)
            for identity, row in zip(scope, rows):
                for field, value in expected[identity].items():
                    assert row[field] == value, (identity, field)
            for field, _ in token_fields.values():
                assert sum(group[field] for group in expected.values()) == report['totals'][field], field
        assert report['totals']['total'] == 790
        assert sum(group['total'] for group in report['clients']) == 790
        assert sum(group['total'] for group in report['providers']) == 790
        assert sum(group['total'] for group in report['models']) == 790
        assert sum(group['total'] for group in report['accounts']) == 790
        _, empty_queue = http('/v8/management/observability/usage/queue?count=100')
        assert json.loads(empty_queue) == []
        _, persisted = http('/v0/management/plugins/client-usage/report')
        assert json.loads(persisted)['totals']['total'] == 790
        if args.no_official_queue:
            print('PASS: plugin preserves all six executions with the official queue disabled',flush=True)
        else:
            print('PASS: official queue vs daily summaries: 6 executions and all 6 summed token fields match; official queue is consumed while plugin history persists',flush=True)
        assert report['totals']['incomplete_usage']==0 and report['totals']['uncertain_cache_read']==0
        print('PASS: actual CPA registration/authentication; two client keys; Codex/Gemini non-stream and SSE; failure/missing usage; CSV; exact total 790 Token',flush=True)
        if not args.keep:
            assert http('/v0/management/plugins/client-usage/data/clear', {})[0]==400
            status,reset=http('/v0/management/plugins/client-usage/data/clear',{'confirm':'clear-history'})
            assert status==200 and json.loads(reset)['deleted_records']==6
            _,empty=http('/v0/management/plugins/client-usage/report')
            assert json.loads(empty)['totals']['calls']==0
            # A new official execution after clearing must count exactly once.
            status,_=http('/v1/chat/completions',{'model':'codex-test','messages':[{'role':'user','content':'after clear'}]},keys[0])
            assert status==200
            for _ in range(60):
                _,fresh=http('/v0/management/plugins/client-usage/report')
                if json.loads(fresh)['totals']['calls']==1:break
                time.sleep(.1)
            assert json.loads(fresh)['totals']['calls']==1 and json.loads(fresh)['totals']['total']==150
            assert any(g['name']=='超超' for g in json.loads(fresh)['clients'])
            print('PASS: authenticated clear requires confirmation, removes all six records, preserves remarks, and counts the next official execution once',flush=True)
        if args.keep:
            info={'url':base,'dashboard':base+'/v0/resource/plugins/client-usage/dashboard','management_key':key,'keys':keys,'port':port,'pid':proc.pid}
            info_path=root/'browser-test.json';info_path.write_text(json.dumps(info));info_path.chmod(0o600)
            print('BROWSER_READY '+str(info_path),flush=True)
            while proc.poll() is None:time.sleep(1)
    finally:
        proc.terminate()
        try:proc.wait(timeout=10)
        except subprocess.TimeoutExpired:proc.kill();proc.wait()
        log.close();upstream.shutdown()
