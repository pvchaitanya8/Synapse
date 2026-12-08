import { useCallback, useEffect, useRef, useState } from 'react'
import { exportNativeRestoreDeviceCopy, listNativeRestoreDeviceCopies } from '../platform/nativeCaptureRestore'
import { inspectRestoreCopyPage, inspectRestoreDeviceCopy } from '../platform/nativeCaptureRestoreResolution'
import type { NativeRestoreCopyCursor, NativeRestoreCopySummary, NativeRestoreDeviceCopy } from '../platform/nativeCaptureRestoreResolution'
import { useAuthStore } from '../store/authStore'
import { workspaceSessionGuard } from '../store/workspaceMutation'
import { formatSyncTime } from '../utils/syncTimestamp'
import { Button } from './ui/Button'
import { IconButton } from './ui/IconButton'
import { Download, Search, X } from './ui/icons'
import ReadOnlyText from './ui/ReadOnlyText'
import { exportRecoveryValue } from './recoveryExport'

type Position={cursor:NativeRestoreCopyCursor|null;previous:(NativeRestoreCopyCursor|null)[]}
const first:Position={cursor:null,previous:[]}
const message=(failure:unknown)=>failure instanceof Error?failure.message:String(failure)

/** Independent of original restore discovery, including missing or damaged original history. */
export default function NativeRestoreDeviceCopies({vaultId,onBusy}:{vaultId:string;onBusy:(value:boolean)=>void}){
  const userId=useAuthStore(state=>state.user?.id),authenticated=useAuthStore(state=>state.isAuthenticated),locked=useAuthStore(state=>state.isLocked)
  const owner=useRef({userId,vaultId}),session=useRef(workspaceSessionGuard()),retired=useRef(false)
  let active=Boolean(!retired.current&&userId&&owner.current.userId===userId&&owner.current.vaultId===vaultId&&authenticated&&!locked)
  try{session.current()}catch{active=false}
  if(!active)retired.current=true
  const scope=useRef(active);scope.current=active
  const [query,setQuery]=useState(''),[composing,setComposing]=useState(false),[loadedSearch,setLoadedSearch]=useState('')
  const [entries,setEntries]=useState<NativeRestoreCopySummary[]>([]),[position,setPosition]=useState(first),[next,setNext]=useState<NativeRestoreCopyCursor|null>(null)
  const [selected,setSelected]=useState<NativeRestoreCopySummary|null>(null),[copy,setCopy]=useState<NativeRestoreDeviceCopy|null>(null)
  const [notes,setNotes]=useState(''),[complete,setComplete]=useState(false),[known,setKnown]=useState(true)
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[listError,setListError]=useState<string|null>(null)
  const alive=useRef(false),sequence=useRef(0),running=useRef(false),input=useRef<HTMLInputElement>(null),heading=useRef<HTMLHeadingElement>(null)
  useEffect(()=>{alive.current=true;const requests=sequence;return()=>{alive.current=false;requests.current++;onBusy(false)}},[onBusy])
  const load=useCallback(async(term:string,target:Position)=>{
    const ticket=++sequence.current,guard=workspaceSessionGuard()
    const current=()=>{try{guard();return alive.current&&scope.current&&ticket===sequence.current}catch{return false}}
    setLoading(true);setListError(null)
    try{
      const result=await listNativeRestoreDeviceCopies(vaultId,{search:term,cursor:target.cursor})
      if(!current())return
      inspectRestoreCopyPage(result,userId!,vaultId,term)
      setEntries(result.entries);setNext(result.next_cursor);setPosition(target);setLoadedSearch(term)
    }catch(failure){if(current())setListError(message(failure))}
    finally{if(current())setLoading(false)}
  },[vaultId,userId])
  useEffect(()=>{
    const requests=sequence;requests.current++
    if(!active||composing)return
    setLoading(true);const timer=window.setTimeout(()=>void load(query,first),query?300:0)
    return()=>{window.clearTimeout(timer);requests.current++}
  },[active,composing,query,load])
  useEffect(()=>{if(!active){setEntries([]);setCopy(null);setSelected(null);setNotes('');onBusy(false)}},[active,onBusy])
  const inspect=async(row:NativeRestoreCopySummary,download=false)=>{
    if(running.current||!active||!userId)return
    running.current=true;setBusy(true);onBusy(true);setError(null)
    if(!download){setSelected(row);setCopy(null);setNotes('');setComplete(false)}
    const guard=workspaceSessionGuard()
    try{
      const result=await exportNativeRestoreDeviceCopy(vaultId,row.draft_id)
      guard();if(!alive.current||!scope.current)return
      const verified=inspectRestoreDeviceCopy(result,row,userId,vaultId)
      if(download)exportRecoveryValue(result,`synapse-preserved-capture-${row.draft_id}.json`)
      else{setCopy(result);setKnown(verified.known);setNotes(String(verified.device.body))}
    }catch(failure){try{guard();if(alive.current&&scope.current)setError(message(failure))}catch{/* Retired account or vault. */}}
    finally{running.current=false;try{guard();if(alive.current&&scope.current){setBusy(false);onBusy(false);if(!download)heading.current?.focus()}}catch{/* Retired account or vault. */}}
  }
  if(!active)return null
  const unavailable=loading||busy||composing||Boolean(listError)||query!==loadedSearch
  return <>
    <div className="research-search"><Search size={17} aria-hidden="true"/><input ref={input} aria-label="Search preserved Captures" placeholder="Search preserved Capture title" maxLength={200} value={query} disabled={busy}
      onCompositionStart={()=>setComposing(true)} onCompositionEnd={()=>setComposing(false)} onChange={event=>setQuery(event.target.value)}/>
      {query&&<IconButton icon={X} label="Clear preserved Capture search" disabled={busy} onClick={()=>{setQuery('');setComposing(false);input.current?.focus()}}/>}</div>
    <div className="recovery-layout">
      <section className="recovery-list" aria-label="Preserved Capture copies" aria-busy={loading}>
        <div className="native-restore-rows">
          {loading&&<p role="status">Loading preserved copies...</p>}
          {listError&&<div className="research-error" role="alert">{listError}<Button variant="ghost" disabled={busy||loading||composing} onClick={()=>void load(query,position)}>Retry preserved copies</Button></div>}
          {entries.map(row=><button type="button" key={row.draft_id} aria-pressed={selected?.draft_id===row.draft_id} disabled={unavailable} onClick={()=>void inspect(row)}><strong>{row.title.trim()||'Untitled Capture'}</strong><time dateTime={row.saved_at}>{formatSyncTime(row.saved_at)}</time><small>Preserved on this device</small></button>)}
          {!loading&&!listError&&!entries.length&&<p>{query?'No matching preserved copies.':'No preserved Capture copies.'}</p>}
        </div>
        <nav className="recovery-actions" aria-label="Preserved Capture pages"><Button variant="ghost" disabled={unavailable||!position.previous.length} onClick={()=>void load(query,{cursor:position.previous.at(-1)??null,previous:position.previous.slice(0,-1)})}>Previous</Button>
          <Button variant="ghost" disabled={unavailable||!next} onClick={()=>{if(next)void load(query,{cursor:next,previous:[...position.previous,position.cursor]})}}>Next</Button></nav>
      </section>
      <section className="recovery-review capture-cloud-review" aria-label="Preserved Capture inspection" aria-busy={busy}>
        {!selected?<p>No preserved copy selected.</p>:<>
          <h3 ref={heading} tabIndex={-1}><strong>{selected.title.trim()||'Untitled Capture'}</strong></h3>
          <p>Preserved {formatSyncTime(selected.saved_at)}. Viewing this copy does not replace current content.</p>
          {error&&<p className="research-error" role="alert">{error}</p>}
          <div className="capture-filing-actions"><Button variant="ghost" disabled={busy} onClick={()=>void inspect(selected)}>Refresh preserved copy</Button></div>
          {copy&&<>
            {!known&&<p>Unfamiliar copy format. Original bytes remain read-only and exportable.</p>}
            <h4>Preserved notes</h4><ReadOnlyText className="capture-filing-text" label="Preserved Capture notes" text={notes}/>
            <details onToggle={event=>setComplete(event.currentTarget.open)}><summary>Complete preserved copy</summary>{complete&&<ReadOnlyText className="capture-filing-text" label="Complete preserved Capture" text={copy.document_json}/>}</details>
            <div className="capture-filing-actions"><Button variant="ghost" disabled={busy} onClick={()=>void inspect(selected,true)}><Download size={16}/>Export preserved copy</Button></div>
          </>}
        </>}
      </section>
    </div>
  </>
}
