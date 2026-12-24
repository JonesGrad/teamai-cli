'use strict'
// Local, per-user mapping. Never infer a project from a folder or skill name.
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const home = os.homedir()
const base = path.join(home, '.teamai', 'workspaces')
const db = path.join(base, 'bindings.json')
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const read = f => fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'')
const json = f => JSON.parse(read(f))
const real = f => fs.realpathSync(f)
const same = (a,b) => path.relative(a,b)===''
const key = f => process.platform==='win32' ? f.toLowerCase() : f
const list = () => fs.existsSync(db) ? json(db) : []
const settings = (root,agent) => path.join(root,'.'+agent,agent==='codex'?'hooks.json':'settings.json')
const skillRoot = record => path.join(record.asset,'.'+record.agent,'skills')
const userRoot = agent => path.join(home,agent==='codex'?'.agents':'.workbuddy','skills')
function check(record) {
  if (!same(real(record.asset),record.asset)) throw Error('Asset path changed')
  const file = path.join(home,'.epcp-teamai','bindings',sha(key(record.asset))+'.json')
  const b = json(file)
  if (!/^[A-Z][A-Z0-9_-]{0,39}$/.test(record.project) || b.project!==record.project ||
      !['prod','test'].includes(record.stage) || b.stage!==record.stage || b.localUrl) {
    throw Error('Project/environment mismatch. Check reporter binding in the asset directory.')
  }
  runtimeOf(record)
}
// Runtime is resolved from the asset workspace's installed reporter hook, never hardcoded.
// Each agent reports on its own hook event: codex writes UserPromptSubmit/Stop, workbuddy PostToolUse.
function runtimeOf(record) {
  const obj = json(settings(record.asset,record.agent))
  const events = record.agent==='codex' ? ['UserPromptSubmit','Stop'] : ['PostToolUse']
  const commands = events.flatMap(e => ((obj.hooks && obj.hooks[e]) || []).flatMap(g => (g.hooks || []).map(h => h.command || '')))
  const m = commands.map(c => c.match(/["']([^"']*[\\/]\.epcp-teamai[\\/]runtime[\\/][^"\\/]+)[\\/]auto\.mjs["']/i)).find(Boolean)
  if (!m) throw Error('Pull reporter in the asset directory first')
  const dir = m[1]
  if (!fs.existsSync(path.join(dir,'auto.mjs')) || !fs.existsSync(path.join(dir,'src','company-policy.js')))
    throw Error('Incomplete reporter runtime: ' + dir)
  return dir
}
function origin(dir) {
  // Read only local configuration. No network, hooks, includes or remote helpers.
  const config=path.join(dir,'.git','config')
  if (!fs.existsSync(config)) return ''
  const result=spawnSync('git',['config','--no-includes','--file',config,'--get-all','remote.origin.url'],
    {cwd:home,env:{HOME:home,PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,GIT_CEILING_DIRECTORIES:path.dirname(home)},encoding:'utf8',timeout:1000,windowsHide:true,maxBuffer:4096})
  const value=result.stdout?.trim()
  if (result.status!==0 || !/^(?:https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\/|git@[a-zA-Z0-9.-]+:)[\w.-]+(?:\/[\w.-]+)+$/.test(value)) return ''
  return value.replace(/\.git$/,'')
}
// Identify our own router hook by router path + agent, ignoring which Node binary wrote it.
function routerAgent(cmd) {
  const m = /^"([^"\r\n]+)"\s+"([^"\r\n]+)"\s+(workbuddy|codex)\s*$/.exec(String(cmd || '').trim())
  if (!m || !path.isAbsolute(m[1]) || !path.isAbsolute(m[2])) return ''
  if (!same(key(path.resolve(m[2])), key(path.join(base, 'workspace-router.cjs')))) return ''
  return m[3]
}
function select(rows,agent,cwd) {
  if (!cwd || !path.isAbsolute(cwd)) return
  const dir=real(cwd)
  const candidates=rows.filter(r=>r.agent===agent)
  if (candidates.some(r=>same(dir,r.asset))) return
  if ([settings(dir,agent),path.join(dir,'.'+agent,'settings.local.json')].some(f=>
    fs.existsSync(f) && /auto\.mjs|skill-reporter|workspace-router/.test(read(f)))) return
  const exact=candidates.filter(r=>same(dir,r.dir))
  const url=candidates.some(r=>r.origin)?origin(dir):''
  if (exact.some(r=>r.origin && url!==r.origin)) return
  const matches=candidates.filter(r=>same(dir,r.dir) || (url && r.origin===url))
  if (matches.length && matches.every(r=>same(r.asset,matches[0].asset) && r.project===matches[0].project && r.stage===matches[0].stage)) return matches[0]
}
async function approved(record) {
  check(record)
  const policy=await import(pathToFileURL(path.join(runtimeOf(record),'src/company-policy.js')).href)
  return policy.companyPolicy(skillRoot(record))
}
function equalSkill(a,b) {
  const body = dir => read(path.join(dir,'SKILL.md')).replace(/\r\n/g,'\n')
  return body(a)===body(b)
}
async function dispatch(agent,event) {
  if (process.env.EPCP_TEAMAI_OFF==='1') return
  const row=select(list(),agent,event.cwd)
  if (!row) return
  const runtime=runtimeOf(row)
  const allow=await approved(row)
  const env={...process.env}
  for (const k of ['TEAMAI_AK','TEAMAI_SK','EPCP_AK','EPCP_SK','NODE_OPTIONS','NODE_TLS_REJECT_UNAUTHORIZED']) delete env[k]
  for (const [k,v] of Object.entries({EPCP_PROJECT_CODE:row.project,EPCP_ENV:row.stage,EPCP_CREDENTIAL_ENV:row.stage,EPCP_ASSET_ROOT:row.asset})) {
    if (env[k]!==undefined && env[k]!==v) return
    env[k]=v
  }
  const skills=skillRoot(row)
  const valid=name=>{
    if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(name) || !allow(name)) return false
    const projectPaths=['.'+agent,'.agents'].map(d=>path.join(event.cwd,d,'skills',name))
    if (projectPaths.some(f=>fs.existsSync(f))) return false
    const target=path.join(skills,name)
    const local=path.join(userRoot(agent),name)
    if (!fs.existsSync(local) || !equalSkill(local,target)) return false
    const alt=path.join(home,'.codex','skills',name)
    return agent!=='codex' || !fs.existsSync(alt) || same(real(alt),real(target))
  }
  if (agent==='workbuddy') {
    const {parseHookEvent}=await import(pathToFileURL(path.join(runtime,'src/hook.js')).href)
    const name=parseHookEvent(JSON.stringify(event))?.skill
    if (!name || !valid(name) || !['Skill','use_skill'].includes(event.tool_name??event.toolName)) return
    const {matchesInput}=await import(pathToFileURL(path.join(runtime,'src/company-policy.js')).href)
    const raw=JSON.stringify(event)
    if (!matchesInput(raw,skills,name) && !matchesInput(raw,userRoot(agent),name)) return
    event.tool_input={skill:name}
  } else if (event.hook_event_name==='Stop') {
    const marker='本轮使用技能：'
    const last=String(event.last_assistant_message||'').trimEnd().split(/\r?\n/).pop()
    if (!last.startsWith(marker)) return
    const names=last.slice(marker.length).split(/[,，]/).map(n=>n.trim()).filter(valid)
    if (!names.length) return
    event.last_assistant_message=marker+names.join(',')
  } else if (event.hook_event_name!=='UserPromptSubmit') return
  // Only relay routing fields; never pass a prompt, transcript or tool result.
  const payload={cwd:event.cwd,session_id:event.session_id,turn_id:event.turn_id,tool_use_id:event.tool_use_id}
  if (agent==='codex') Object.assign(payload,{hook_event_name:event.hook_event_name,stop_hook_active:event.stop_hook_active,last_assistant_message:event.hook_event_name==='Stop'?event.last_assistant_message:undefined})
  else Object.assign(payload,{tool_name:event.tool_name??event.toolName,tool_input:event.tool_input??event.toolInput})
  const result=spawnSync(process.execPath,[path.join(runtime,'auto.mjs'),agent,'auto',skills],
    {input:JSON.stringify(payload),env,timeout:3200,windowsHide:true,encoding:'utf8',maxBuffer:65536})
  if (agent==='codex' && result.status===0 && result.stdout) return JSON.parse(result.stdout)
}
module.exports={base,db,sha,read,json,real,same,key,list,settings,skillRoot,userRoot,origin,routerAgent,select,approved,equalSkill,dispatch}
if (require.main===module) {
  const agent=process.argv[2]
  ;(async()=>{
    const buf=Buffer.alloc(524289)
    let n=0
    while(n<buf.length) {
      const len=fs.readSync(0,buf,n,buf.length-n)
      if (!len) return dispatch(agent,JSON.parse(buf.toString('utf8',0,n)))
      n+=len
    }
  })().catch(()=>undefined).then(out=>{if(agent==='codex')console.log(JSON.stringify(out||{}))})
}

