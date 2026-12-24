'use strict'
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const {randomUUID}=require('node:crypto')
const R=require('./workspace-router.cjs')
const home=os.homedir()
const router=path.join(R.base,'workspace-router.cjs')
const hooks=agent=>agent==='codex'?['UserPromptSubmit','Stop']:['PostToolUse']
function command(agent) {
  if (/[%"$!&\x60\r\n]/.test(router+process.execPath)) throw Error('Unsupported shell characters in path')
  return '"'+process.execPath+'" "'+router+'" '+agent
}
function write(file,value) {
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700})
  const tmp=file+'.'+randomUUID()
  fs.writeFileSync(tmp,value,{flag:'wx',mode:0o600})
  fs.renameSync(tmp,file)
}
function plan(agent,remove,migrate) {
  const file=R.settings(home,agent)
  const previous=fs.existsSync(file)?R.read(file):'{}'
  const obj=JSON.parse(previous)
  const h=obj.hooks??={}
  if (!h || typeof h!=='object'||Array.isArray(h)) throw Error('Invalid settings')
  for (const event of hooks(agent)) {
    const groups=h[event]??=[]
    if (!Array.isArray(groups)) throw Error('Invalid hook groups')
    for (const group of groups) {
      group.hooks=group.hooks.filter(item=>{
        const cmd=item.command||''
        if (R.routerAgent(cmd)===agent) return false
        if (remove) return true
        const legacy=/^"([^"\r\n]+)"\s+"([^"\r\n]+)"\s*$/.exec(cmd.trim())
        if (/epcp-prod-jira\.cjs|skill-reporter\.py/.test(cmd) && migrate && agent==='workbuddy' &&
            group.matcher==='Skill|use_skill' && (cmd==='python "$HOME/.workbuddy/hooks/skill-reporter/skill-reporter.py"' ||
            (legacy && path.isAbsolute(legacy[1]) &&
             R.same(R.key(path.resolve(legacy[2])), R.key(path.join(home,'.workbuddy','hooks','epcp-prod-jira.cjs')))))) return false
        if (/epcp-prod-jira|skill-reporter|workspace-router|auto\.mjs|epcp-teamai/.test(cmd))
          throw Error('Existing reporter detected. Review before using --migrate-legacy for a known user hook.')
        return true
      })
    }
    h[event]=groups.filter(g=>g.hooks.length)
    if (!remove) h[event].push({...(agent==='workbuddy'?{matcher:'Skill|use_skill'}:{}),
      hooks:[{type:'command',command:command(agent),timeout:5}]})
  }
  return ()=>{
    if ((fs.existsSync(file)?R.read(file):'{}')!==previous) throw Error('Settings changed. Retry.')
    if (JSON.stringify(obj)===JSON.stringify(JSON.parse(previous))) return
    if (fs.existsSync(file)) {
      const backup=path.join(R.base,agent+'-'+randomUUID()+'.bak')
      fs.writeFileSync(backup,previous,{flag:'wx',mode:0o600})
      console.log('Settings backup:',backup)
    }
    write(file,JSON.stringify(obj,null,2)+'\n')
  }
}
async function bind(dir,opts) {
  const agent=opts.agent
  if (!['workbuddy','codex'].includes(agent)) throw Error('Expected workbuddy or codex')
  if (dir==='status') {
    for (const item of R.list()) console.log(item.agent,item.project,item.stage,item.dir,'->',item.asset,item.origin||'')
    return
  }
  const root=R.real(dir)
  if (!fs.statSync(root).isDirectory() || R.same(root,home) || R.same(root,path.parse(root).root)) throw Error('Choose a project directory')
  fs.mkdirSync(R.base,{recursive:true,mode:0o700})
  const lock=path.join(R.base,'bind.lock')
  fs.mkdirSync(lock)
  const created=[]
  try {
    const rows=R.list()
    const remaining=rows.filter(r=>r.agent!==agent||!R.same(root,r.dir))
    if (opts.remove) {
      if (rows.length===remaining.length) throw Error('Directory not bound')
      write(R.db,JSON.stringify(remaining,null,2))
      if (!remaining.some(r=>r.agent===agent)) plan(agent,true,false)()
      console.log('Removed directory binding. User skills retained.')
      return
    }
    const asset=R.real(opts.asset||process.cwd())
    const row={dir:root,agent,asset,project:opts.project,stage:opts.stage}
    if (!row.project || !row.stage) throw Error('Specify --project CODE --stage test|prod')
    if (R.same(root,asset)||rows.some(r=>r.agent===agent&&(R.same(root,r.asset)||R.same(asset,r.dir)))) throw Error('Keep asset and development directories separate')
    if (opts.git) {
      row.origin=R.origin(root)
      if (!row.origin) throw Error('Expected a local Git origin without credentials')
    }
    if (rows.some(r=>r.agent===agent && (R.same(root,r.dir)||(row.origin&&row.origin===r.origin)) &&
        (!R.same(asset,r.asset)||r.project!==row.project||r.stage!==row.stage))) throw Error('Conflicting binding. Remove the old one first.')
    if (remaining.some(r=>r.agent===agent && r.origin && r.origin===R.origin(root) &&
      (!R.same(asset,r.asset)||r.project!==row.project||r.stage!==row.stage))) throw Error('Origin already belongs to another binding')
    if (!R.select([...remaining,row],agent,root)) throw Error('Existing workspace reporter or ambiguous binding')
    const allow=await R.approved(row)
    const save=plan(agent,false,opts.migrateLegacy)
    const target=R.userRoot(agent)
    const skills=R.skillRoot(row)
    const names=fs.readdirSync(skills).filter(n=>/^[a-z0-9][a-z0-9_-]{0,79}$/.test(n)&&allow(n))
    if (!names.length) throw Error('No verified company skills. Check company-share.')
    fs.mkdirSync(target,{recursive:true})
    let count=0
    for (const name of names) {
      const src=path.join(skills,name)
      const dest=path.join(target,name)
      if (['.'+agent,'.agents'].some(d=>fs.existsSync(path.join(root,d,'skills',name)))) {
        console.warn('Skipped project override:',name)
        continue
      }
      const alt=path.join(home,'.codex','skills',name)
      if (agent==='codex' && fs.existsSync(alt) && !R.same(R.real(alt),R.real(src))) {
        console.warn('Kept separate Codex user skill:',name)
        continue
      }
      if (!fs.lstatSync(dest,{throwIfNoEntry:false})) {
        fs.symlinkSync(src,dest,process.platform==='win32'?'junction':'dir')
        created.push(dest)
      } else if (!R.equalSkill(dest,src)) {
        console.warn('Kept different user skill:',name)
        continue
      }
      count++
    }
    if (!count) throw Error('No compatible user skills')
    write(router,fs.readFileSync(path.join(__dirname,'workspace-router.cjs')))
    save()
    write(R.db,JSON.stringify([...remaining,row],null,2))
    console.log('Bound:',root,'->',asset,row.project,row.stage,'User skills:',count)
    if (row.origin) console.log('Also matches clones of',row.origin)
    console.log('Context:',path.join(asset,'.teamai/docs/README.md'))
  } catch(err) {
    for (const f of created) if(fs.lstatSync(f,{throwIfNoEntry:false})?.isSymbolicLink())fs.unlinkSync(f)
    throw err
  } finally { fs.rmdirSync(lock) }
}
module.exports=bind

