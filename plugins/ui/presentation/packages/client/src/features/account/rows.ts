import { resolveAvatarUrl, resolveDisplayName } from '../../shared/identity'
import { buildElement } from '../../../../engine/src/dom.ts'
import type { HostAccountMenu } from '../../shared/host-account-menu'
import { copy } from './copy'

/** Shared account rows for both the host menu and the Web drawer. */
export function createAccountRows(options: { hostMenu: Pick<HostAccountMenu, 'trigger' | 'settingsTrigger' | 'openSettings'> }) {
  const hostMenu = options.hostMenu

  /**
   * The profile picture's address, or null when there is none usable. It
   * comes from the account service, so only http(s) URLs are accepted, and it
   * is set as a property — never written into markup.
   */
  function accountPhotoUrl(raw: unknown) {
    if (typeof raw !== 'string' || raw === '' || !URL.canParse(raw, window.location.href)) return null
    const url = new URL(raw, window.location.href)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  }

  function clearAccountPhoto(avatarEl: Element) {
    const photo = avatarEl.querySelector('.dsh-claude-account-photo')
    if (photo === null) return
    avatarEl.removeChild(photo)
    if (avatarEl.hasAttribute('data-dsh-claude-photo')) avatarEl.removeAttribute('data-dsh-claude-photo')
  }

  /**
   * Paint (or clear) the picture inside the avatar circle. The address comes
   * from the identity chain (shared/identity.ts): the account's own avatar,
   * then nothing — and the brand mark the stylesheet draws shows through. The
   * account's avatar is a real `<img>` layered over that mark rather than a
   * CSS background: the host's own avatar `<img>` carries
   * `referrerPolicy="no-referrer"`, which is what the picture host expects,
   * and a background cannot drop the referrer. A picture that fails to load
   * hides itself, so the mark underneath shows instead of an empty circle.
   */
  function syncAccountAvatar(avatarEl: Element | null) {
    if (avatarEl === null) return
    const src = accountPhotoUrl(resolveAvatarUrl())
    let photo = avatarEl.querySelector<HTMLImageElement>('.dsh-claude-account-photo')
    if (src === null) {
      clearAccountPhoto(avatarEl)
      return
    }
    if (photo === null) {
      const image = document.createElement('img')
      image.className = 'dsh-claude-account-photo'
      image.alt = ''
      // The browser schedules the picture's fetch by visibility and keeps its
      // decode off the opening path.
      image.loading = 'lazy'
      image.decoding = 'async'
      image.draggable = false
      image.referrerPolicy = 'no-referrer'
      image.addEventListener('load', () => { image.hidden = false })
      image.addEventListener('error', () => { image.hidden = true })
      avatarEl.appendChild(image)
      photo = image
    }
    if (photo.getAttribute('src') !== src) photo.src = src
    if (!avatarEl.hasAttribute('data-dsh-claude-photo')) avatarEl.setAttribute('data-dsh-claude-photo', '')
  }

  function buildAccountHeader(username: string) {
    const header = buildElement('div', 'dsh-claude-account-popover-header')
    const rowEl = buildElement('div', 'dsh-claude-account-popover-row')

    const nameEl = buildElement('div', 'dsh-claude-account-popover-name', username)

    const divider = buildElement('div', 'dsh-claude-account-popover-divider')
    // The role is what the shared separator rule reads (shared/popover.css), so
    // this line is the same line as every other separator in a card.
    divider.setAttribute('role', 'separator')

    rowEl.appendChild(nameEl)
    header.appendChild(rowEl)
    header.appendChild(divider)
    return header
  }

  /**
   * The nickname the header shows: the identity chain first (a custom
   * nickname, the account's own name, the OS-user probe), then the
   * host's own rendered label when the chain resolved nothing — on the host
   * path that label is the host's own account name, so a host whose profile
   * read failed still shows what it renders.
   */
  function accountDisplayName(hostRow: Element | null) {
    const resolved = resolveDisplayName()
    if (resolved) return resolved
    if (hostRow !== null) {
      const label = (hostRow.textContent || '').trim()
      if (label) return label
    }
    return copy('accountNameFallback')
  }

  function syncAccountHeader(root: Element | null, hostRow: Element | null) {
    if (root === null) return
    const nameEl = root.querySelector('.dsh-claude-account-popover-name')
    const username = accountDisplayName(hostRow)
    if (nameEl && nameEl.textContent !== username) nameEl.textContent = username
  }

  function buildHostContainer() {
    const container = buildElement('div', 'dsh-claude-account-inject')
    container.appendChild(buildAccountHeader(accountDisplayName(hostMenu.trigger())))
    return container
  }

  function buildSettingsItem() {
    const item = document.createElement('button')
    item.type = 'button'
    item.className = 'dsh-claude-popover-item'
    item.setAttribute('data-action', 'settings')
    item.innerHTML =
      '<span class="dsh-claude-popover-item-icon">' +
        '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
          '<circle cx="12" cy="12" r="3"></circle>' +
          '<path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path>' +
        '</svg>' +
      '</span>' +
      '<span class="dsh-claude-popover-item-text"></span>'
    item.addEventListener('click', e => {
      e.stopPropagation()
      hostMenu.openSettings()
    })
    return item
  }

  /**
   * The settings row names and opens whatever the host's settings entry is:
   * its settings button, or the 设置 item of its account menu. The
   * self-built path is used exactly when the host has no account area, so
   * there is no host copy of this row to step aside for.
   */
  function syncSettingsItem(settingsItem: Element | null) {
    if (settingsItem === null) return
    let labelText = copy('accountSettingsRow')
    const trigger = hostMenu.settingsTrigger()
    if (trigger) {
      let txt = (trigger.textContent || '').trim()
      if (!txt) txt = trigger.getAttribute('aria-label') || ''
      if (txt) labelText = txt
    }
    const txtEl = settingsItem.querySelector('.dsh-claude-popover-item-text')
    if (txtEl && txtEl.textContent !== labelText) txtEl.textContent = labelText
  }

  return {
    syncAvatar: syncAccountAvatar,
    buildHeader: buildAccountHeader,
    syncHeader: syncAccountHeader,
    buildHostContainer,
    buildSettingsItem,
    syncSettingsItem
  }
}
