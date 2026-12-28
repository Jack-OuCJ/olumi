/** Directory choices are local to this browser. Session menus and the file tree use the same checkout path. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { DirectoryPreferences } from '@deepseek-ai/dsh-client-ui-open-in-app/client'

/** One store per directory so writes from other windows cannot overwrite unrelated paths. */
export class WorkspacePreferences implements DirectoryPreferences {
  private readonly stores = new Map<string, SnapshotStore<string>>()

  constructor(readonly workspaceActions?: DirectoryPreferences['workspaceActions']) {}

  private forDirectory(path: string): SnapshotStore<string> {
    let store = this.stores.get(path)
    if (!store) {
      store = createSnapshotStore('', { persist: { name: `dsh.open-in-app.workspace:${path}` } })
      this.stores.set(path, store)
    }
    return store
  }

  read(path: string): string {
    return this.forDirectory(path).getSnapshot()
  }

  remember(path: string, appId: string): void {
    this.forDirectory(path).set(appId)
  }
}
