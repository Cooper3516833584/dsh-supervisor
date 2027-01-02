"""Drive the real Codex tool router with a deterministic, loopback-only Responses fixture."""
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import re,json,os,shutil,subprocess,threading,uuid,sys,tempfile
repo=Path(__file__).resolve().parent.parent
temp=Path(tempfile.mkdtemp(prefix='host211-',dir=os.getenv('DSH_TEST_ROOT')))
home=temp/'codex'
work=temp/'work'
for d in [home,work,temp/'dsh',temp/'bench']:d.mkdir()
(work/'hello.py').write_text('def greeting():\n    return "hello"\n')
patch=temp/'offline.yml'
patch.write_text(json.dumps([{'insert':[{'id':'offline-probe','name':(repo/'tests/fixture.mjs').as_posix()}]}]))
server=str(Path(os.getenv('DSH_TEST_SERVER',str(repo/'dist/server.js'))).resolve(strict=True))
env={'DSH_HISTORY_DIR':str(temp/'db'),'DSH_BENCH_DIR':str(temp/'bench'),'DSH_HOME':str(temp/'dsh'),'DSH_MODEL':'mock','DSH_PROVIDER':'offline-probe','DSH_SUPERVISOR_PATCH':str(patch),'DSH_COLLECT_SEC':'90','DSH_REQUIRE_THREAD':'1','DSH_PRIMARY_RUNTIME':''}
def dumps(x):return json.dumps(x,ensure_ascii=True)
for i,mode in enumerate(['pure','delegated']):
 info=dict(schema='dsh-bench-1',mode=mode,thread=str(i),start=2*i+1,end=2*i+2,passed=True,complete=True,values={'effective':100-i},**{k:'fixture' for k in ['source','prompt','checks','model','effort','environment']})
 (temp/'bench'/(mode+'.json')).write_text(dumps(info))
bound=threading.Event()
host_id=None
def fixture():
 run={}
 def call(tool,**args):
  data={**args}
  if tool=='usage':data.update(run)
  result=yield tool,data
  return result
 assert bound.wait(20) and host_id
 status=yield from call('status')
 if 'Missing host thread' in dumps(status):
  print('Binding: explicit fallback',flush=True)
  status=yield from call('status',hostThreadId=host_id)
 else:print('Binding: automatic',flush=True)
 assert status['thread']==host_id
 assert (yield from call('compare',baseline='pure',candidate='delegated'))['comparable']
 yield from call('storage',action='stats')
 start=yield from call('begin',view='structured',workspace=str(work),goal='Exercise the local fixture in this directory only.',complexity='simple',discovery='required')
 run['runId']=start['runId']
 assert start['version']=='2.11.0'
 inv=yield from call('discover')
 yield from call('decide',delivery=inv['events'][0]['delivery'],decision='accept',note='Read-only inventory verified.',manualEvidence='No changes in source.',)
 plan={'requirements':[{'id':'R','text':'Check greeting'}],'phases':[{'id':'A','title':'Check greeting','steps':['ASK_FIRST. Ask a question about the fixture and report. Do not edit files.'],'examples':['greeting() returns hello'],'targets':['hello.py'],'writes':[],'requirements':['R'],'acceptance':['Read-only verification'],'manual':'Inspect greeting and run a probe.', 'verification':{'contracts':[{'id':'C01','priority':'critical','title':'Greeting','targets':['hello.py::greeting'],'invariants':['Return hello.']}] }}]}
 yield from call('plan',action='submit',plan=plan)
 yield from call('control',phaseId='A',action='pause')
 yield from call('control',phaseId='A',action='resume',note='Setup reconciled',reconciled=True)
 yield from call('dispatch',collect=False)
 batch=yield from call('wait',timeoutSec=90)
 question=next(e for e in batch['events'] if e['kind']=='question')
 batch=yield from call('respond',delivery=question['delivery'],action='answer',result={'answers':[{'id':'color','selected':['blue']}]})
 ev=next(e for e in batch['events'] if e['kind']=='review_ready')
 phase={'delivery':ev['delivery']}
 rendered=yield from call('read',**phase,kind='delivery',view='agent',section='contracts')
 assert 'Return hello.' in rendered and 'End '+ev['delivery'] in rendered
 query={'mode':'source','file':'hello.py','ranges':[{'start':1,'end':2}]}
 unit=next(u for u in ev['units'] if u['contract']=='C01')
 result=yield from call('inspect',**phase,queries=[query,{'mode':'symbol','symbol':'greeting'},{'mode':'contract','contract':'C01'},{'mode':'proof','ids':unit['basis']}])
 assert unit['basis'][0] in result['data'] and 'Return hello.' in dumps(result['results'])
 assert 'return ' in dumps(result['data'])
 fallback=yield from call('read',**phase,kind='inspect',query=query)
 assert 'return ' in dumps(fallback['data'])
 probe=yield from call('review',**phase,action='function_cases',contract='C01',verification={'target':'hello.greeting','cases':[{'args':[],'expected':'hello'}]})
 assert probe['ok']
 yield from call('decide',**phase,decision='accept',verified=[dict(units=[unit['id']],evidence=[probe['id']],finding='The greeting returned hello in an isolated Python test.')],note='Greeting verified',manualEvidence='Source and independent assertion matched.')
 assert (yield from call('finish',note='Verified on an isolated fixture.'))['state']=='DONE'
 assert 'measurementStatus' in (yield from call('usage'))
 start=yield from call('begin',requestId=str(uuid.uuid4()),workspace=str(work),goal='Read hello.py only. Report its behavior.',complexity='simple',startDiscovery=True,prepare={'mode':'source_copy','destinationParent':str(temp)})
 assert isinstance(start,str) and 'DISCOVERY' in start and 'End D' in start
 header=json.loads(start.splitlines()[0])
 run['runId']=header['runId']
 assert header['prepared']['files']==1
 delivery=re.search(r'End (D\d+)',start)[1]
 copied=Path(header['prepared']['workspace']).resolve()
 assert copied.parent==temp.resolve() and copied!=work and copied.name.startswith('work-')
 (copied/'hello.py').unlink()
 supplemental=yield from call('control',action='reconcile_preparation',delivery=delivery)
 assert (copied/'hello.py').read_bytes()==(work/'hello.py').read_bytes()
 assert isinstance(supplemental,str) and 'End D' in supplemental
 delivery=re.search(r'End (D\d+)',supplemental)[1]
 facts=yield from call('read',delivery=delivery,kind='facts')
 assert len(facts)>0
 plan['phases'][0]['steps']=['Read hello.py and report the result without editing.']
 plan['phases'][0]['facts']=[facts[0]['id']]
 result=yield from call('plan',action='submit',discoveryReview={'delivery':delivery,'confirmed':[facts[0]['id']],'finding':'Read-only inventory and copy verified.'},plan=plan,dispatch=['A'])
 assert isinstance(result,str) and 'End D' in result and '## contracts' in result
 initial=re.search(r'End (D\d+)',result)[1]
 result=yield from call('decide',delivery=initial,decision='reject',defects=[{'actual':'The report omitted a boundary condition for a value named tbd.','expected':'Report the greeting and preserve the source.','fix':'Re-read hello.py without edits.','regression':'Check the original greeting again.'}])
 assert 'End D' in result and initial!=re.search(r'End (D\d+)',result)[1]
 ev=(yield from call('read',kind='delivery',view='structured',delivery=re.search(r'End (D\d+)',result)[1]))['events'][0]
 assert ev['phase']=='A' and 'Units ' in result
 unit=ev['units'][0]
 lookup=yield from call('inspect',delivery=ev['delivery'],queries=[{'mode':'proof_index','units':[unit['id']],'include':['sites','cases']},{'mode':'proof','ids':unit['basis']}])
 paths=yield from call('inspect',delivery=ev['delivery'],mode='review_paths',units=[unit['id']])
 assert paths['results'][0]['value'][0]['unit']==unit['id']
 assert lookup['data']=={} and lookup['results'][0]['value'][0]['bundle']==unit['basis'][0]
 assert lookup['results'][1]['value']['index'][0]['unit']==unit['id']
 contents=yield from call('inspect',delivery=ev['delivery'],mode='proof',ids=unit['basis'],full=True)
 assert unit['basis'][0] in contents['data']
 delivery=ev['delivery']
 resume=yield from call('read',delivery=delivery,kind='resume_delivery',receivedSections=['execution'])
 assert 'End '+delivery in resume and '## execution' not in resume
 data=yield from call('inspect',delivery=delivery,queries=[{'mode':m} for m in ['behavior','equivalent_paths','entrypoints','effect_sources','identity_resolution','policy_coverage','missing_assertions','changed_behavior','failure_identity']])
 assert len(data['results'])==9 and all('value' in x for x in data['results'])
 probe=yield from call('review',delivery=delivery,action='probe',contract='C01',verification={'kind':'configuration_matrix','entry':'hello.greeting','cases':[{'expected':'hello'}]})
 assert probe['ok']
 same=yield from call('review',delivery=delivery,action='probe',contract='C01',verification={'kind':'configuration_matrix','entry':'hello.greeting','cases':[{'expected':'hello'}]})
 assert same['reused'] and same['id']==probe['id']
 wrong=yield from call('review',delivery=delivery,action='probe',contract='C01',verification={'kind':'python','source':'from hello import greeting\nassert greeting(1) == "hello"'})
 assert not wrong['ok'] and wrong['signatureError']
 fixed=yield from call('review',delivery=delivery,action='probe',contract='C01',replacesProbe=wrong['id'],correction='Fixture greeting accepts no arguments.',verification={'kind':'python','source':'from hello import greeting\nassert greeting() == "hello"'})
 assert fixed['ok'] and fixed['replacesProbe']==wrong['id']
 saved=yield from call('review',delivery=delivery,action='checkpoint',verified=[dict(units=[ev['units'][0]['id']],finding='Isolated greeting invocation returned hello.')])
 assert saved['saved']==[ev['units'][0]['id']]
 yield from call('decide',delivery=delivery,decision='accept',manualEvidence='Read-only verification completed.')
 assert (yield from call('finish',summary='Completed the second run.',deliverables=['hello.py']))['state']=='DONE'
 assert len((yield from call('usage',scope='task'))['attempts'])==1
 assert (yield from call('usage',scope='phase',phaseId='A'))['scope']=='phase'

def parse(raw):
 if raw.lstrip().startswith('# D') or '\n# D' in raw:return raw
 return json.loads(raw)
tools={}
done=[]
gen=fixture()
last=None
failure=None
code_mode=False
class Handler(BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_POST(self):
  global last,failure,code_mode
  try:
   raw=self.rfile.read(int(self.headers['Content-Length']))
   body=json.loads(raw)
   if not tools and not last:
    available=body.get('tools',[])+[t for m in body['input'] if m.get('type')=='additional_tools' for t in m['tools']]
    code_mode=any(x.get('name')=='functions' and any(s.get('name')=='exec' for s in x.get('tools',[])) for x in available)
    for x in available:
     for f in x.get('tools',[x]):
      if 'dsh_' in f.get('name',''):tools['dsh_'+f['name'].split('dsh_')[-1]]=f
    if tools:print('names',list(tools),flush=True)
    else:print('Router tools',[(x.get('type'),x.get('name'),[a.get('name') for a in x.get('tools',[])]) for x in available],flush=True)
   if last:
    out=next(x for x in reversed(body['input']) if x.get('call_id')==last and 'output' in x)['output']
    if code_mode:
     raw=out if isinstance(out,str) else out[-1]['text']
     value=parse(raw.split('RESULT=',1)[-1].strip())
     if last=='call_list':
      for key in value:tools[key.split('__')[-1]]={'name':key}
      print('Code Mode names',list(tools),flush=True)
      value=None
    else:value=parse(out[-1]['text'] if isinstance(out,list) else out)
    assert not value or 'error' not in value or (done==['status'] and 'Missing host thread' in dumps(value)),str(value)[:300]
   else:value=None
   try:
    if not last and code_mode:
     last='call_list'
     code='text("RESULT="+JSON.stringify(ALL_TOOLS.filter(x=>x.name.includes("__dsh_")).map(x=>x.name)))'
    else:
     name,args=gen.send(value)
     last='call_'+uuid.uuid4().hex;done.append(name);print(name,flush=True)
     assert 'dsh_'+name in tools, 'Codex did not advertise dsh_'+name+' in the tool list'
     f=tools['dsh_'+name]
     if code_mode:
      code='// @exec: {"yield_time_ms":3700000}\nconst r=await tools.'+f['name']+'('+dumps(args)+');text("RESULT="+r.content[0].text)'
     else:item={'type':'function_call','namespace':'mcp__dsh_supervisor','name':f['name'],'arguments':dumps(args),'id':'fc_'+uuid.uuid4().hex,'call_id':last,'status':'completed'}
    if code_mode:item={'type':'custom_tool_call','namespace':'functions','name':'exec','input':code,'id':'ctc_'+uuid.uuid4().hex,'call_id':last,'status':'completed'}
   except StopIteration:
    item={'type':'message','id':'msg_'+uuid.uuid4().hex,'role':'assistant','status':'completed','content':[{'type':'output_text','text':'Host verification completed.','annotations':[]}]}
   self.send_response(200)
   self.send_header('Content-Type','text/event-stream')
   self.end_headers()
   response={'id':'resp_'+uuid.uuid4().hex,'object':'response','status':'completed','output':[item]}
   for event in [{'type':'response.created','response':{**response,'status':'in_progress','output':[]}}, {'type':'response.output_item.done','output_index':0,'item':item},{'type':'response.completed','response':response}]:
    self.wfile.write(('event: '+event['type']+'\ndata: '+dumps(event)+'\n\n').encode())
  except Exception as e:
   failure=e;self.send_error(400,str(e));print(type(e).__name__,str(e)[:350],flush=True)
srv=ThreadingHTTPServer(('127.0.0.1',0),Handler)
threading.Thread(target=srv.serve_forever,daemon=True).start()
config=f"""
model = "gpt-6.2-sol"
model_provider = "local_fixture"
approval_policy = "never"
[model_providers.local_fixture]
name = "Host verification"
base_url = "http://127.0.0.1:{srv.server_port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[mcp_servers.dsh-supervisor]
required = true
command = {dumps(shutil.which("node"))}
args = [{dumps(server)}]
cwd = {dumps(str(Path(server).resolve().parent.parent))}
env_vars = ["CODEX_THREAD_ID"]
startup_timeout_sec = 45
tool_timeout_sec = 180
default_tools_approval_mode = "approve"
[mcp_servers.dsh-supervisor.env]
"""+''.join(k+' = '+dumps(v)+'\n' for k,v in env.items())
(home/'config.toml').write_text(config,encoding='utf8')
print(temp,flush=True)
cli=shutil.which('codex.exe') or shutil.which('codex')
child={k:v for k,v in os.environ.items() if not k.startswith(('DSH_','CODEX_','OPENAI_','DEEPSEEK_'))}
child.update(CODEX_HOME=str(home),NO_PROXY='127.0.0.1,localhost')
reports=[]
with (temp/'stderr.txt').open('w',encoding='utf8') as errors:
 proc=subprocess.Popen([cli,'exec','--skip-git-repo-check','--ephemeral','--json','Verify the local MCP fixture.'],env=child,cwd=work,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=errors,encoding='utf8',errors='replace')
 timer=threading.Timer(220,proc.kill)
 timer.start()
 try:
  for line in proc.stdout:
   if not line.startswith('{'):continue
   report=json.loads(line)
   reports.append(report)
   if report.get('type')=='thread.started':
    host_id=report['thread_id']
    bound.set()
  proc.wait()
 finally:
  timer.cancel()
  srv.shutdown()
  srv.server_close()
stderr=(temp/'stderr.txt').read_text(encoding='utf8',errors='replace')
if proc.returncode or failure:print(stderr[-600:])
if failure:raise failure
assert proc.returncode==0 and 'Skipping MCP tool' not in stderr
executed=[x['item'] for x in reports if x.get('type')=='item.completed' and x.get('item',{}).get('type')=='mcp_tool_call']
assert len(executed)==len(done)
verified=executed[1:] if done[:2]==['status','status'] else executed
assert all(t['status']=='completed' and not t['error'] for t in verified)
assert len({t['tool'] for t in verified})==16
assert len(tools)==16 and set(tools)=={x['tool'] for x in executed}
print('Real host calls succeeded:',len(verified),'unique tools:',len(tools))
