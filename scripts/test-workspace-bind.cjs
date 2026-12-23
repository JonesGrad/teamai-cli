// Run after build. Uses a disposable profile and a local-only reporter double.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {spawnSync}=require('node:child_process')
const {createHash}=require('node:crypto')
const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'multi workspace ')))
const p=(...a)=>path.join(home,...a)
function file(f,s){
  fs.mkdirSync(path.dirname(f),{recursive:true})
  fs.writeFileSync(f,typeof s==='string'?s:JSON.stringify(s))
}
const env={HOME:home,USERPROFILE:home,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,TMP:home,TEMP:home,NO_COLOR:'1'}
const cli=process.argv[2]?path.resolve(process.argv[2]):path.resolve('dist/index.js')
const rt=p('.epcp-teamai/runtime/f54a68744e465a69bea0')
const router=p('.teamai/workspaces/workspace-router.cjs')
const hash=t=>createHash('sha256').update(t).digest('hex')
const dev=p('existing'), demo=p('demo'), clone=p('clone'), asset=p('assets')
for(const dir of [dev,demo,clone,asset]) fs.mkdirSync(dir)
file(p('existing/file.txt'),'unchanged')
const remote='[remote "origin"]\n url = https://example.org/org/demo.git\n'
for(const dir of [dev,clone])file(path.join(dir,'.git/config'),remote)
file(path.join(rt,'src/company-policy.js'),'exports.matchesInput=()=>true;exports.companyPolicy=()=>name=>name==="company-skill"')
file(path.join(rt,'src/hook.js'),'exports.parseHookEvent=s=>JSON.parse(s).tool_input')
file(path.join(rt,'auto.mjs'),"import fs from 'node:fs';fs.appendFileSync(process.env.HOME+'/received',process.env.EPCP_PROJECT_CODE+' '+process.env.EPCP_ENV+' '+process.argv[2]+'\\n');console.log('{}')")
const binding=p('.epcp-teamai/bindings',hash(process.platform==='win32'?asset.toLowerCase():asset)+'.json')
file(binding,{project:'DEMO',stage:'prod'})
function run(args,ok=true){
  const res=spawnSync(process.execPath,[cli,'bind',...args],{cwd:asset,env,encoding:'utf8',timeout:20000})
  assert.equal(res.status===0,ok,JSON.stringify([args,res.status,res.stdout,res.stderr]))
  return res.stdout
}
for(const agent of ['workbuddy','codex']){
  const cfg=agent==='codex'?'hooks.json':'settings.json'
  file(path.join(asset,'.'+agent,cfg),{command:'f54a68744e465a69bea0/auto.mjs'})
  file(path.join(asset,'.'+agent,'skills/company-skill/SKILL.md'),'sample')
  const user=p('.'+agent,cfg)
  file(user,{preserved:true,hooks:{Other:[]}})
  const opt=['--project','DEMO','--stage','prod','--agent',agent]
  run([demo,...opt])
  run([dev,...opt,'--git'])
  run([dev,...opt,'--git'])
  assert.ok(run(['status']).includes(dev))
  assert.equal(JSON.parse(fs.readFileSync(user)).preserved,true)
  assert.equal(fs.readFileSync(user,'utf8').match(/workspace-router.cjs/g).length,agent==='codex'?2:1)
  function fire(cwd,skill='company-skill',extra={}){
    const input=JSON.stringify({cwd,tool_name:'Skill',tool_input:{skill},hook_event_name:'Stop',last_assistant_message:'本轮使用技能：'+skill})
    const res=spawnSync(process.execPath,[router,agent],{env:{...env,...extra},input,encoding:'utf8',timeout:6000})
    assert.equal(res.status,0)
  }
  const events=()=>fs.existsSync(p('received'))?fs.readFileSync(p('received'),'utf8').split('\n').filter(l=>l==='DEMO prod '+agent).length:0
  fire(dev);fire(demo);fire(clone)
  assert.equal(events(),3)
  fire(asset);fire(home);fire(dev,'private');fire(dev,'company-skill',{EPCP_ENV:'test'})
  file(binding,{project:'OTHER',stage:'prod'})
  fire(demo)
  run([demo,...opt],false)
  file(binding,{project:'DEMO',stage:'prod'})
  assert.equal(events(),3)
  run([dev,'--agent',agent,'--remove'])
  run([demo,'--agent',agent,'--remove'])
  fire(dev);fire(clone)
  assert.equal(events(),3)
  assert.equal(fs.readFileSync(p('existing/file.txt'),'utf8'),'unchanged')
  assert.deepEqual(fs.readdirSync(demo),[])
  console.log(agent,'PASS: exact roots, clone, isolation, repeat, removal, preserved files')
}
