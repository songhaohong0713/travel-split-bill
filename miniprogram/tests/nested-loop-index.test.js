const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')

const root=path.join(__dirname,'..')
function templates(dir){return fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?(e.name==='node_modules'?[]:templates(path.join(dir,e.name))):e.name.endsWith('.wxml')?[path.join(dir,e.name)]:[])}

// A nested wx:for without wx:for-index hides the outer row's index, so a button
// in it reports its own position instead of the row it belongs to.
function hiddenIndexUses(source){
 const open=[],found=[]
 for(const m of source.matchAll(/<(\/?)([\w-]+)((?:"[^"]*"|[^">])*?)(\/?)>|\{\{(.*?)\}\}/gs)){
  const [,closing,tag,attrs,selfClosing,text]=m,line=source.slice(0,m.index).split('\n').length
  if(closing){open.pop();continue}
  if(tag){
   const name=/wx:for="/.test(attrs)?(/wx:for-index="(\w+)"/.exec(attrs)||[])[1]||'index':null
   if(!selfClosing)open.push(name)
   const loops=open.filter(Boolean).concat(selfClosing&&name?[name]:[])
   const values=[...attrs.matchAll(/\{\{(.*?)\}\}/gs)].map(v=>v[1]).join(' ')
   if(loops.length>1&&loops[loops.length-1]==='index'&&/\bindex\b/.test(values))found.push(line)
  }else{
   const loops=open.filter(Boolean)
   if(loops.length>1&&loops[loops.length-1]==='index'&&/\bindex\b/.test(text))found.push(line)
  }
 }
 assert.deepEqual(open,[],'unbalanced tags')
 return found
}

test('no button in a nested loop reports its own index as the row index',()=>{
 const files=templates(root);assert.ok(files.length>5)
 const bad=files.flatMap(f=>hiddenIndexUses(fs.readFileSync(f,'utf8')).map(line=>path.relative(root,f)+':'+line))
 assert.deepEqual(bad,[])
})

test('the check notices a hidden row index',()=>{
 const inner=extra=>`<view wx:for="{{rows}}"><button wx:for="{{item.actions}}" wx:for-item="action" ${extra} data-index="{{index}}">x</button></view>`
 assert.equal(hiddenIndexUses(inner('')).length,1)
 assert.equal(hiddenIndexUses(inner('wx:for-index="actionIndex"')).length,0)
})
