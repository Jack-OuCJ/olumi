/** Directory choices are local to this browser. Session menus and the file tree use the same checkout path. */
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'

/** One owner per directory launcher; the legacy scalar remains readable by older clients. */
export class WorkspacePreferences {
  /** Last application selected in any directory. */
  readonly choice = createSnapshotStore('', { persist: { name: 'dsh.open-in-app.choice' } })
  private readonly stores = new Map<string, SnapshotStore<string>>()

  /**
   * Share one persisted selection per local directory without overwriting other windows' paths.
   * @param path - Absolute directory captured by the caller.
   * @returns The stable choice source for that directory, empty until explicitly selected.
   */
  readonly forDirectory = (path: string): SnapshotStore<string> => {
    let store = this.stores.get(path)
    if (!store) {
      store = createSnapshotStore('', { persist: { name: `dsh.open-in-app.workspace:${path}` } })
      this.stores.set(path, store)
    }
    return store
  }

  /**
   * Update the directory override and shared default together.
   * @param appId - Application selected by a successful gesture.
   * @param path - Directory captured before the launch, or absent for a global choice.
   */
  remember(appId: string, path?: string): void {
    if (path) this.forDirectory(path).set(appId)
    this.choice.set(appId)
  }
}
