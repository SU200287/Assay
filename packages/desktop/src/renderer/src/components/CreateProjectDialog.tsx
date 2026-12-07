import { useEffect, useRef, useState } from 'react'
import { useOccludesBrowser } from '../browser-occlusion'
import { useCore } from '../core-store'
import { filesHere, pickFolder } from '../desktop-bridge'
import { t } from '../i18n'
import { MAX_PROJECT_NAME } from '../preferences'
import { sourceProject } from '../project-choices'
import { projectName } from '../project-names'
import { CloseIcon, FolderIcon, PlusIcon } from './icons'

/** 先收集项目显示名和源目录，确认后才交给侧栏创建会话。 */
export function CreateProjectDialog({ close, create, knownPath }: {
  knownPath(path: string): string | undefined
  close(): void
  create(path: string, name: string): void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const [folder, setFolder] = useState('')
  const [customName, setCustomName] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [error, setError] = useState('')
  const existing = folder ? knownPath(folder) : undefined
  const name = existing ? projectName(existing) : customName ?? (folder ? projectName(folder).slice(0, MAX_PROJECT_NAME) : '')

  useEffect(() => {
    dialog.current?.showModal()
    nameInput.current?.focus()
  }, [])

  async function chooseFolder() {
    setPicking(true)
    setError('')
    try {
      const picked = await pickFolder(folder || undefined)
      if (!picked) return
      // 工作树沿用源项目的名称。换目录时只更新自动名称，保留手填名称。
      const { rpc } = useCore.getState()
      setFolder(rpc ? await sourceProject(rpc, picked) : picked)
      setCustomName((current) => current?.trim() ? current : null)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setPicking(false)
    }
  }

  return (
    <dialog ref={dialog} className="modal create-project-dialog" aria-labelledby="create-project-title" onCancel={close}>
      <form className="modal-body" onSubmit={(event) => {
        event.preventDefault()
        if (folder && name.trim() && !picking) create(folder, name.trim())
      }}>
        <header className="modal-header">
          <h2 id="create-project-title">{t('CreateProject.title')}</h2>
          <button type="button" className="icon-button" aria-label={t('BackdropPicker.close')} onClick={close}><CloseIcon /></button>
        </header>
        <label className="create-project-name">
          <FolderIcon />
          <input
            ref={nameInput}
            className="input"
            aria-label={t('ConversationList.projectName')}
            placeholder={t('ConversationList.projectName')}
            maxLength={MAX_PROJECT_NAME}
            value={name}
            readOnly={Boolean(existing)}
            onChange={(event) => setCustomName(event.target.value)}
          />
        </label>
        <div className="modal-field">
          <span className="modal-label">{t('CreateProject.sourceFolder')}</span>
          <div className="create-project-source">
            <span>{folder || t(filesHere() ? 'CreateProject.localFolder' : 'ServerFolder.title')}</span>
            <button type="button" className="button" disabled={picking} onClick={() => void chooseFolder()}>
              {folder ? <FolderIcon /> : <PlusIcon />}
              {t(folder ? 'CreateProject.change' : 'CreateProject.add')}
            </button>
          </div>
        </div>
        {error && <p role="alert" className="modal-error">{error}</p>}
        <footer className="modal-footer">
          <button type="button" className="button ghost" onClick={close}>{t('MobileSettings.cancel')}</button>
          <button type="submit" className="button primary" disabled={!folder || !name.trim() || picking}>
            {t(existing ? 'CreateProject.openExisting' : 'CreateProject.title')}
          </button>
        </footer>
      </form>
    </dialog>
  )
}
