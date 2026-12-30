/** Local target information shared by docked and floating file previews. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import type { WorkspaceFileTarget } from '@deepseek-ai/dsh-api-workspace-files/types'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { FileTypeIcon } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import type { SessionFile } from './rpc.ts'
import { humanBytes } from './failure-line.ts'
import css from './TextPreview.module.css'

/** Inspect the addressed Session file without reading it as a document. */
export type InspectTarget = (file: SessionFile, signal: AbortSignal) => Promise<RemoteResult<WorkspaceFileTarget>>

/**
 * @param file - decoded Session address; remote files use their own document provider.
 * @param signal - tab lifetime.
 * @param inspect - local inspection, if provided by this Host.
 * @returns the current tab's inspection and a cancellable refresh.
 */
export function useFileTarget(file: SessionFile, signal: AbortSignal, inspect: InspectTarget | undefined) {
  const [answer, setAnswer] = useState<{ file: SessionFile; result: RemoteResult<WorkspaceFileTarget> | null }>()
  const controller = useRef<AbortController | undefined>(undefined)
  const required = file.hostId === undefined && inspect !== undefined
  const refresh = useCallback((onFile?: () => void) => {
    if (!required || signal.aborted) return
    controller.current?.abort()
    controller.current = new AbortController()
    const lifetime = AbortSignal.any([signal, controller.current.signal])
    setAnswer(undefined)
    void inspect(file, lifetime).then((result) => {
      if (lifetime.aborted) return
      setAnswer({ file, result })
      if (result.ok && result.value.kind === 'file') onFile?.()
    }, () => {
      if (!lifetime.aborted) setAnswer({ file, result: null })
    })
  }, [required, inspect, file, signal])
  useEffect(() => {
    refresh()
    return () => { controller.current?.abort() }
  }, [refresh])
  const result = required && answer?.file === file ? answer.result : undefined
  return { result, required, pending: required && result === undefined, refresh }
}

/**
 * @param props - checked target and localized labels.
 * @returns identity and available attributes, never an executable control.
 */
export function TargetDetails({ target, t }: PropsLocale<'sidebarDocumentPreview'> & { readonly target: WorkspaceFileTarget }) {
  const name = target.name || pathPartsOf(target.absolutePath).name || target.absolutePath
  return <>
    <div className={css.heading}>
      {target.icon?.startsWith('data:image/png;base64,')
        ? <img src={target.icon} width={64} height={64} alt="" />
        : <FileTypeIcon kind={target.kind === 'directory' ? 'folder' : 'other'} size={36} />}
      <div className={css.identity}>
        <h2 className={css.name}><bdi>{name}</bdi></h2>
        <span>{t(`target.${target.kind}`)}</span>
      </div>
    </div>
    <dl className={css.attributes}>
      {target.version && <><dt>{t('target.version')}</dt><dd>{target.version}</dd></>}
      {target.architecture && <><dt>{t('target.architecture')}</dt><dd>{target.architecture}</dd></>}
      {target.bytes !== undefined && <><dt>{t('target.size')}</dt><dd>{humanBytes(target.bytes)}</dd></>}
      <dt>{t('target.path')}</dt><dd><bdi>{target.absolutePath}</bdi></dd>
    </dl>
  </>
}
