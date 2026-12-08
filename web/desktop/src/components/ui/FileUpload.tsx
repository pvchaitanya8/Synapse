import { useEffect, useRef, useState } from 'react'
import { validateAttachmentFile } from '../../platform/fileUploads'
import { Button } from './Button'
import { IconButton } from './IconButton'
import { Paperclip, RotateCcw, X } from './icons'

type UploadJob = { id: string; file: File; status: 'queued' | 'uploading' | 'failed' | 'cancelled'; error?: string }

export function FileUpload({ upload, disabled = false }: {
  upload: (file: File, signal: AbortSignal) => Promise<void>
  disabled?: boolean
}) {
  const [jobs, setJobs] = useState<UploadJob[]>([])
  const [dragging, setDragging] = useState(false)
  const [feedback, setFeedback] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const controllers = useRef(new Map<string, AbortController>())
  const queue = useRef<Promise<void>>(Promise.resolve())
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    const activeControllers = controllers.current
    return () => { mounted.current = false; activeControllers.forEach(controller => controller.abort()) }
  }, [])

  const start = (job: UploadJob) => {
    const controller = new AbortController()
    controllers.current.set(job.id, controller)
    setJobs(current => current.map(item => item.id === job.id ? { ...item, status: 'queued', error: undefined } : item))
    queue.current = queue.current.catch(() => undefined).then(async () => {
      if (!mounted.current || controller.signal.aborted) return
      setJobs(current => current.map(item => item.id === job.id ? { ...item, status: 'uploading' } : item))
      try {
        await upload(job.file, controller.signal)
        if (!mounted.current || controller.signal.aborted) return
        setJobs(current => current.filter(item => item.id !== job.id))
        setFeedback(`${job.file.name} uploaded.`)
      } catch (error) {
        if (!mounted.current || controller.signal.aborted) return
        setJobs(current => current.map(item => item.id === job.id ? {
          ...item, status: 'failed', error: error instanceof Error ? error.message : 'Upload failed. Retry this file.',
        } : item))
      } finally {
        if (controllers.current.get(job.id) === controller) controllers.current.delete(job.id)
      }
    })
  }

  const addFiles = (files: File[]) => {
    if (disabled) return
    if (jobs.length + files.length > 20) { setFeedback('Finish or remove pending files before adding more. The queue holds 20 files.'); return }
    const additions = files.map(file => {
      const error = validateAttachmentFile(file)
      return { id: crypto.randomUUID(), file, status: error ? 'failed' : 'queued', error } as UploadJob
    })
    setJobs(current => [...current, ...additions])
    setFeedback('')
    additions.filter(job => !job.error).forEach(start)
  }

  const cancel = (job: UploadJob) => {
    controllers.current.get(job.id)?.abort()
    setJobs(current => current.map(item => item.id === job.id ? {
      ...item, status: 'cancelled', error: 'Stopped waiting. Retry to check whether the file was saved.',
    } : item))
  }

  return <div className="file-upload">
    <div className={`file-upload-zone${dragging ? ' is-dragging' : ''}`} role="group" aria-label="File attachments"
      onDragOver={event => { event.preventDefault(); if (!disabled) setDragging(true) }}
      onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
      onDrop={event => { event.preventDefault(); setDragging(false); addFiles(Array.from(event.dataTransfer.files)) }}>
      <input ref={input} type="file" multiple hidden aria-label="Choose attachment files"
        onChange={event => { addFiles(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = '' }} />
      <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => input.current?.click()}><Paperclip size={16} aria-hidden="true" /> Attach file</Button>
      <span>25 MB per file</span>
    </div>
    <p className="file-upload-feedback" role="status">{feedback}</p>
    {jobs.length > 0 && <ul className="file-upload-queue" aria-label="Upload queue">
      {jobs.map(job => <li key={job.id}>
        <div className="file-upload-details"><strong title={job.file.name}>{job.file.name}</strong>
          <span>{job.status === 'uploading' ? 'Uploading' : job.status === 'queued' ? 'Waiting' : job.status === 'cancelled' ? 'Stopped' : 'Not uploaded'}</span>
          {job.error && <p role="alert">{job.error}</p>}
          {job.status === 'uploading' && <div className="file-upload-progress" role="progressbar" aria-label={`Uploading ${job.file.name}`} />}
        </div>
        {job.status === 'failed' || job.status === 'cancelled'
          ? <><IconButton icon={RotateCcw} label={`Retry ${job.file.name}`} disabled={disabled || Boolean(validateAttachmentFile(job.file))} onClick={() => start(job)} />
            <IconButton icon={X} label={`Remove ${job.file.name} from queue`} onClick={() => setJobs(current => current.filter(item => item.id !== job.id))} /></>
          : <IconButton icon={X} label={`Cancel ${job.file.name}`} onClick={() => cancel(job)} />}
      </li>)}
    </ul>}
  </div>
}
