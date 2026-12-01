localStorage.removeItem("session");
const socket = io(window.location.origin, {
    withCredentials: true,
    transports: ['websocket']
})

function showModal({message, withInput = false, defaultValue = '', previewUrl = null, confirmLabel = ''}) {
    return new Promise((resolve) => {
        const overlay = document.querySelector('#modal-overlay')
        const msgEl = document.querySelector('#modal-message')
        const inputEl = document.querySelector('#modal-input')
        const confirmBtn = document.querySelector('#modal-confirm')
        const cancelBtn = document.querySelector('#modal-cancel')

        const preview = document.querySelector('#modal-emoji-preview')
        preview.hidden = !previewUrl
        if (previewUrl) preview.src = previewUrl
        confirmBtn.textContent = confirmLabel || (previewUrl ? 'delete emoji' : 'confirm')
        msgEl.textContent = message
        inputEl.style.display = withInput ? 'block' : 'none'
        inputEl.value = defaultValue
        if (window.openAdminModal) window.openAdminModal(overlay)
        else overlay.style.display = 'flex'
        if (withInput) inputEl.focus()

        let closing = false
        function cleanUp(result) {
            if (closing) return
            closing = true
            const finish = () => {
                preview.hidden = true
                preview.removeAttribute('src')
                overlay.style.display = 'none'
                confirmBtn.removeEventListener('click', onConfirm)
                cancelBtn.removeEventListener('click', onCancel)
                if (withInput) inputEl.removeEventListener('keydown', onKey)
                resolve(result)
            }
            if (window.closeAdminModal) window.closeAdminModal(overlay, finish)
            else finish()
        }
        function onConfirm() {
            cleanUp(withInput ? inputEl.value : true)
        }
        function onCancel() {
            cleanUp(withInput ? null : false)
        }
        function onKey(e) {
            if (e.key === "Enter") {
                e.preventDefault()
                onConfirm()
            } else if (e.key === "Escape") {
                e.preventDefault()
                onCancel()
            }
        }
        confirmBtn.addEventListener('click', onConfirm)
        cancelBtn.addEventListener('click', onCancel)
        if (withInput) inputEl.addEventListener('keydown', onKey)
    })
}

function showToast(message, type = 'info') {
    if (window.showAdminToast) return window.showAdminToast(message, type)
    const container = document.querySelector('#toast-container')
    const toast = document.createElement('div')
    toast.className = `toast ${type}`
    toast.textContent = message
    container.appendChild(toast)

    setTimeout(() => {
        toast.style.opacity = '0'
        toast.style.transform = 'translateY(10px)'
        toast.style.transition = 'opacity 0.2s, transform 0.2s'
        setTimeout(() => toast.remove(), 200)
    }, 3000)
}

function copyToClipboard(text) {
    navigator.clipboard.writeText(text).then(() => {
        showToast('copied to clipboard', 'success')
    }).catch(() => {
        showToast('failed to copy', 'error')
    }) 
}

let selectedEmoji = null
let emojisData = []
let loaded = false
let loadError = ''
let loadRequest = 0
let busy = false
let previewUrl = null
const drawer = document.querySelector('#admin-emoji-drawer')
const backdrop = document.querySelector('#admin-emoji-drawer-backdrop')
const detail = document.querySelector('#admin-emoji-detail')
const search = document.querySelector('#admin-emoji-search')
const sort = document.querySelector('#admin-emoji-sort')
const bulkInput = document.querySelector('#admin-emoji-bulk-input')
const maxFileSize = 2 * 1024 * 1024
const imageTypes = ['image/png', 'image/gif', 'image/webp', 'image/jpeg']
const bulkStatusLabels = {pending: 'ready', uploading: 'uploading…', added: 'added'}
let bulkItems = []
const selectedShortcodes = new Set()
const selectAll = document.querySelector('#admin-emoji-select-all')
let shownShortcodes = []
let deleteProgress = ''

function shortcodeFromFile(file) {
    return file.name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_').slice(0, 32)
}

function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
}

async function readResponse(res) {
    if (res.redirected) {
        window.location.href = '/'
        throw new Error('sign in again to manage emoji')
    }
    const data = await res.json()
    if (!res.ok || data.success === false) throw new Error(data.error || 'request failed')
    return data
}

async function loadEmojis() {
    const request = ++loadRequest
    try {
        const res = await fetch('/admin/emoji/list', {credentials: 'same-origin'})
        const data = await readResponse(res)
        if (request !== loadRequest) return
        emojisData = data.emojis || []
        const available = new Set(emojisData.map(emoji => emoji.shortcode))
        for (const shortcode of selectedShortcodes) if (!available.has(shortcode)) selectedShortcodes.delete(shortcode)
        loaded = true
        loadError = ''
        if (selectedEmoji) {
            const updated = emojisData.find(emoji => emoji.shortcode === selectedEmoji.shortcode)
            if (updated) selectedEmoji = updated
            else if (!busy) closeEmoji()
        }
    } catch (e) {
        if (request !== loadRequest) return
        loadError = 'failed to load emoji. use refresh to try again.'
        showToast(e.message, 'error')
    }
    renderEmojis()
}

function renderEmojis() {
    const list = document.querySelector('#admin-emoji-list')
    const state = document.querySelector('#admin-emoji-state')
    const table = document.querySelector('#admin-emoji-table-wrap')
    const query = search.value.trim().toLowerCase()
    const filtered = emojisData.filter(emoji => emoji.shortcode.toLowerCase().includes(query))
        .sort((a, b) => {
            if (sort.value === 'newest') {
                const timeA = a.uploadedAt ? Date.parse(a.uploadedAt) : NaN
                const timeB = b.uploadedAt ? Date.parse(b.uploadedAt) : NaN
                if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) return timeB - timeA
                if (Number.isFinite(timeA) !== Number.isFinite(timeB)) return Number.isFinite(timeA) ? -1 : 1
                return a.shortcode.localeCompare(b.shortcode)
            }
            return sort.value === 'asc' ? a.shortcode.localeCompare(b.shortcode) : b.shortcode.localeCompare(a.shortcode)
        })
    const focused = document.activeElement?.dataset.emojiOpen
    list.replaceChildren()
    state.hidden = loaded && !loadError && filtered.length > 0
    table.hidden = !state.hidden
    state.textContent = loadError || (!loaded ? 'loading emoji…'
        : emojisData.length === 0 ? 'no custom emoji yet. use add emoji to upload your first image.'
        : 'no emoji match your search.')
    document.querySelector('#admin-emoji-count').textContent = loaded ? 'custom emoji (' + emojisData.length + ')' : 'custom emoji'
    document.querySelector('#admin-emoji-results').textContent = loaded && !loadError
        ? filtered.length + ' of ' + emojisData.length + ' emoji' : ''
    document.querySelector('#admin-emoji-reset').hidden = !query && sort.value === 'newest'
    shownShortcodes = filtered.map(emoji => emoji.shortcode)
    for (const emoji of filtered) {
        const row = element('tr', 'admin-directory-row')
        row.classList.toggle('selected', selectedEmoji?.shortcode === emoji.shortcode && drawer.open)
        row.classList.toggle('checked', selectedShortcodes.has(emoji.shortcode))
        const selectCell = element('td')
        const selectLabel = element('label', 'admin-emoji-select')
        const checkbox = element('input')
        checkbox.type = 'checkbox'
        checkbox.checked = selectedShortcodes.has(emoji.shortcode)
        checkbox.disabled = busy
        checkbox.setAttribute('aria-label', 'select ' + emoji.shortcode)
        checkbox.addEventListener('change', () => {
            if (checkbox.checked) selectedShortcodes.add(emoji.shortcode)
            else selectedShortcodes.delete(emoji.shortcode)
            row.classList.toggle('checked', checkbox.checked)
            renderSelection()
        })
        selectLabel.append(checkbox)
        selectCell.append(selectLabel)
        const cell = element('td')
        const identity = element('div', 'admin-directory-identity')
        const thumbnail = element('div', 'admin-emoji-thumbnail')
        const image = element('img')
        image.src = emoji.url
        image.alt = ''
        image.loading = 'lazy'
        thumbnail.append(image)
        identity.append(thumbnail, element('code', 'admin-emoji-shortcode', emoji.shortcode))
        cell.append(identity)
        const actionCell = element('td')
        const button = element('button', 'admin-user-open')
        button.type = 'button'
        button.dataset.emojiOpen = emoji.shortcode
        button.setAttribute('aria-label', 'view ' + emoji.shortcode)
        const icon = element('i', 'ti ti-chevron-right')
        icon.setAttribute('aria-hidden', 'true')
        button.append(icon)
        button.disabled = busy
        button.addEventListener('click', () => openEmoji(emoji))
        actionCell.append(button)
        row.append(selectCell, cell, actionCell)
        row.addEventListener('click', event => {
            if (!busy && !event.target.closest('button, label, input')) button.click()
        })
        list.append(row)
    }
    renderSelection()
    if (focused && !drawer.open) [...list.querySelectorAll('[data-emoji-open]')]
        .find(button => button.dataset.emojiOpen === focused)?.focus()
}

function renderSelection() {
    const shownSelected = shownShortcodes.filter(shortcode => selectedShortcodes.has(shortcode)).length
    selectAll.checked = shownShortcodes.length > 0 && shownSelected === shownShortcodes.length
    selectAll.indeterminate = shownSelected > 0 && shownSelected < shownShortcodes.length
    selectAll.disabled = busy || !shownShortcodes.length
    document.querySelector('#admin-emoji-selection').hidden = !selectedShortcodes.size && !deleteProgress
    document.querySelector('#admin-emoji-selection-count').textContent = deleteProgress || selectedShortcodes.size + ' selected'
    document.querySelector('#admin-emoji-selection-clear').disabled = busy
    document.querySelector('#admin-emoji-selection-delete').disabled = busy || !selectedShortcodes.size
}

async function deleteSelected() {
    if (busy || !selectedShortcodes.size) return
    const shortcodes = [...selectedShortcodes].sort((a, b) => a.localeCompare(b))
    const count = shortcodes.length
    const confirmed = await showModal({
        confirmLabel: 'delete ' + count + ' emoji',
        message: 'permanently delete ' + count + ' emoji?\n\n' + shortcodes.slice(0, 10).join(' ')
            + (count > 10 ? ' and ' + (count - 10) + ' more' : '')
            + '\n\nthis removes the images from storage. old messages will show the shortcodes instead.'
    })
    if (!confirmed || busy) return
    busy = true
    setBusy(true)
    let deleted = 0
    for (const [index, shortcode] of shortcodes.entries()) {
        deleteProgress = 'deleting ' + (index + 1) + ' of ' + count + '…'
        renderSelection()
        try {
            const res = await fetch('/admin/emoji/delete', {
                method: 'POST', headers: {'content-type': 'application/json'},
                body: JSON.stringify({shortcode})
            })
            await readResponse(res)
            selectedShortcodes.delete(shortcode)
            emojisData = emojisData.filter(emoji => emoji.shortcode !== shortcode)
            deleted++
        } catch (e) {
            if (e.message === 'emoji not found') {
                selectedShortcodes.delete(shortcode)
                deleted++
            }
        }
    }
    deleteProgress = ''
    busy = false
    setBusy(false)
    const failed = count - deleted
    if (failed) showToast(deleted + ' deleted, ' + failed + ' failed and stay selected', deleted ? 'info' : 'error')
    else showToast(deleted === 1 ? 'emoji deleted' : deleted + ' emoji deleted', 'success')
    await loadEmojis()
}

function releasePreview() {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    previewUrl = null
}

function closeEmoji(animate = false) {
    if (busy || document.querySelector('#modal-overlay').style.display !== 'none') return
    window.closeAdminDrawer(drawer, () => {
        drawer.close()
        backdrop.hidden = true
        document.body.classList.remove('admin-drawer-open')
        selectedEmoji = null
        releasePreview()
        releaseBulk()
        renderEmojis()
    }, animate === true)
}

function showDrawer() {
    if (!drawer.open) drawer.show()
    backdrop.hidden = false
    document.body.classList.add('admin-drawer-open')
    renderEmojis()
}

function openEmoji(emoji = null) {
    if (busy) return
    releaseBulk()
    selectedEmoji = emoji
    renderEmojiEditor()
    showDrawer()
}

function releaseBulk() {
    for (const item of bulkItems) URL.revokeObjectURL(item.url)
    bulkItems = []
}

function openBulk(files) {
    if (busy || !files.length) return
    if (!bulkItems.length) {
        releasePreview()
        selectedEmoji = null
    }
    const taken = new Set([...emojisData.map(emoji => emoji.shortcode),
        ...bulkItems.filter(item => item.status !== 'invalid').map(item => ':' + item.name + ':')])
    bulkItems = bulkItems.concat(files.map(file => {
        const name = shortcodeFromFile(file)
        const item = {file, name, url: URL.createObjectURL(file), status: 'pending', error: ''}
        if (!imageTypes.includes(file.type) || file.size > maxFileSize || !file.size) {
            item.error = 'not a PNG, GIF, WebP, or JPEG up to 2 MB'
        } else if (!/^[a-z0-9_]{1,32}$/.test(name)) {
            item.error = 'file name can’t be used as a shortcode'
        } else if (taken.has(':' + name + ':')) {
            item.error = 'shortcode already in use'
        }
        if (item.error) item.status = 'invalid'
        else taken.add(':' + name + ':')
        return item
    }))
    renderBulkEditor()
    showDrawer()
}

function renderBulkEditor() {
    detail.replaceChildren()
    document.querySelector('#admin-emoji-drawer-title').textContent = 'bulk upload'
    const pending = bulkItems.filter(item => item.status === 'pending' || item.status === 'failed')
    const list = element('div', 'admin-emoji-bulk-grid')
    for (const item of bulkItems) {
        const row = element('div', 'admin-emoji-bulk-item ' + item.status)
        const thumbnail = element('div', 'admin-emoji-thumbnail')
        const image = element('img')
        image.src = item.url
        image.alt = ''
        thumbnail.append(image)
        const info = element('div', 'admin-emoji-bulk-info')
        item.statusEl = element('span', 'admin-emoji-bulk-status', item.error || bulkStatusLabels[item.status])
        info.append(element('code', 'admin-emoji-shortcode', item.name ? ':' + item.name + ':' : item.file.name),
            item.statusEl)
        row.append(thumbnail, info)
        if (item.status !== 'invalid') {
            const progress = element('div', 'admin-emoji-bulk-progress')
            progress.setAttribute('role', 'progressbar')
            progress.setAttribute('aria-label', 'upload progress for ' + item.file.name)
            item.barEl = element('span')
            progress.append(item.barEl)
            row.append(progress)
            setBulkProgress(item, item.status === 'added' ? 1 : item.progress || 0)
        }
        if (item.status !== 'added' && item.status !== 'uploading') {
            const remove = element('button', 'admin-emoji-bulk-remove')
            remove.type = 'button'
            remove.disabled = busy
            remove.setAttribute('aria-label', 'remove ' + item.file.name)
            const icon = element('i', 'ti ti-x')
            icon.setAttribute('aria-hidden', 'true')
            remove.append(icon)
            remove.addEventListener('click', () => {
                URL.revokeObjectURL(item.url)
                bulkItems = bulkItems.filter(other => other !== item)
                if (bulkItems.length) renderBulkEditor()
                else closeEmoji()
            })
            row.append(remove)
        }
        list.append(row)
    }
    const actions = element('div', 'admin-emoji-bulk-actions')
    const choose = element('button', '', 'add image')
    choose.type = 'button'
    choose.disabled = busy
    choose.addEventListener('click', () => bulkInput.click())
    const submit = element('button', 'admin-emoji-primary', busy ? 'uploading…'
        : pending.length ? 'add ' + pending.length + ' emoji' : 'add')
    submit.type = 'button'
    submit.disabled = busy || !pending.length
    submit.addEventListener('click', uploadBulk)
    actions.append(choose, submit)
    detail.append(actions, list)
}

function setBulkProgress(item, fraction) {
    item.progress = fraction
    if (!item.barEl) return
    item.barEl.style.width = Math.round(fraction * 100) + '%'
    item.barEl.parentElement.setAttribute('aria-valuenow', String(Math.round(fraction * 100)))
}

function uploadWithProgress(url, body, onProgress) {
    return new Promise((resolve, reject) => {
        const request = new XMLHttpRequest()
        request.open('POST', url)
        request.withCredentials = true
        request.upload.addEventListener('progress', event => {
            if (event.lengthComputable) onProgress(event.loaded / event.total)
        })
        request.addEventListener('load', () => {
            let data = null
            try { data = JSON.parse(request.responseText) } catch {}
            if (request.status >= 200 && request.status < 300 && data && data.success !== false) resolve(data)
            else reject(new Error(data?.error || 'request failed'))
        })
        request.addEventListener('error', () => reject(new Error('network error, try again')))
        request.send(body)
    })
}

async function uploadBulk() {
    if (busy) return
    const pending = bulkItems.filter(item => item.status === 'pending' || item.status === 'failed')
    if (!pending.length) return
    busy = true
    setBusy(true)
    let added = 0
    for (const item of pending) {
        item.status = 'uploading'
        item.error = ''
        item.progress = 0
        renderBulkEditor()
        const payload = new FormData()
        payload.append('shortcode', item.name)
        payload.append('file', item.file)
        try {
            const data = await uploadWithProgress('/admin/emoji/add', payload, fraction => {
                setBulkProgress(item, fraction)
                item.statusEl.textContent = fraction < 1 ? 'uploading… ' + Math.round(fraction * 100) + '%' : 'saving…'
            })
            item.status = 'added'
            emojisData = emojisData.filter(emoji => emoji.shortcode !== data.emoji.shortcode)
            emojisData.push(data.emoji)
            added++
        } catch (e) {
            item.status = 'failed'
            item.error = e.message
        }
    }
    busy = false
    setBusy(false)
    const failed = pending.length - added
    if (failed) {
        renderBulkEditor()
        showToast(added + ' added, ' + failed + ' failed', added ? 'info' : 'error')
    } else {
        showToast(added === 1 ? 'emoji added' : added + ' emoji added', 'success')
        closeEmoji()
    }
    await loadEmojis()
}

function renderEmojiEditor() {
    releasePreview()
    detail.replaceChildren()
    const existing = selectedEmoji
    document.querySelector('#admin-emoji-drawer-title').textContent = existing ? 'emoji details' : 'add emoji'
    const form = element('form', 'admin-emoji-form')
    const preview = element('div', 'admin-emoji-editor-preview')
    const image = element('img')
    image.alt = 'emoji preview'
    image.hidden = !existing
    if (existing) image.src = existing.url
    const placeholder = element('span', '', 'drop an image here or choose one below')
    placeholder.hidden = !!existing
    preview.append(image, placeholder)

    const nameLabel = element('label', 'admin-users-filter', 'shortcode')
    const name = element('input')
    name.id = 'admin-emoji-name'
    name.name = 'shortcode'
    name.placeholder = 'happy_cat'
    name.value = existing ? existing.shortcode.slice(1, -1) : ''
    name.readOnly = !!existing
    name.required = true
    name.maxLength = existing ? Math.max(32, name.value.length) : 32
    if (!existing) name.pattern = '[a-z0-9_]{1,32}'
    name.autocomplete = 'off'
    nameLabel.append(name)
    const help = element('p', 'admin-emoji-help', existing
        ? 'replacing the image keeps this shortcode.'
        : '1–32 lowercase letters, numbers, or underscores. colons are added automatically.')
    const fileLabel = element('label', 'admin-users-filter', existing ? 'replacement image' : 'image')
    const file = element('input')
    file.type = 'file'
    file.name = 'file'
    file.accept = imageTypes.join(',')
    file.required = true
    fileLabel.append(file)
    const error = element('p', 'admin-emoji-error')
    error.setAttribute('role', 'alert')
    const updateChosenFile = () => {
        releasePreview()
        error.textContent = ''
        const chosen = file.files[0]
        const invalid = chosen && (!imageTypes.includes(chosen.type) || chosen.size > maxFileSize || !chosen.size)
        file.setCustomValidity(invalid ? 'choose a PNG, GIF, WebP, or JPEG image up to 2 MB.' : '')
        if (chosen && !invalid) {
            previewUrl = URL.createObjectURL(chosen)
            image.src = previewUrl
            image.hidden = false
            placeholder.hidden = true
            if (!existing && !name.value) name.value = shortcodeFromFile(chosen)
        } else {
            image.hidden = !existing
            placeholder.hidden = !!existing
            if (existing) image.src = existing.url
        }
        if (invalid) error.textContent = file.validationMessage
    }
    file.addEventListener('change', updateChosenFile)

    preview.tabIndex = 0
    preview.setAttribute('role', 'button')
    preview.setAttribute('aria-label', existing ? 'choose a replacement image' : 'choose an image')
    preview.addEventListener('click', () => {
        if (!file.disabled) file.click()
    })
    preview.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        if (!file.disabled) file.click()
    })

    const handleImageDrop = event => {
        event.preventDefault()
        preview.classList.remove('drag-over')
        const dropped = [...(event.dataTransfer?.files || [])]
        if (!dropped.length) return
        const transfer = new DataTransfer()
        transfer.items.add(dropped[0])
        file.files = transfer.files
        file.dispatchEvent(new Event('change', {bubbles: true}))
    }
    for (const target of [preview, fileLabel]) {
        target.addEventListener('dragover', event => {
            event.preventDefault()
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
            preview.classList.add('drag-over')
        })
        target.addEventListener('dragleave', event => {
            if (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget)) {
                preview.classList.remove('drag-over')
            }
        })
        target.addEventListener('drop', handleImageDrop)
    }
    const submit = element('button', 'admin-emoji-primary', existing ? 'replace image' : 'add emoji')
    submit.type = 'submit'
    form.append(preview, nameLabel, help, fileLabel,
        element('p', 'admin-emoji-help', 'PNG, GIF, WebP, or JPEG · up to 2 MB'), error, submit)
    form.addEventListener('submit', async event => {
        event.preventDefault()
        if (busy || !form.reportValidity()) return
        const payload = new FormData(form)
        busy = true
        error.textContent = ''
        submit.textContent = 'uploading…'
        setBusy(true)
        let uploaded = false
        try {
            const res = await fetch(existing ? '/admin/emoji/replace' : '/admin/emoji/add', {
                method: 'POST', credentials: 'same-origin', body: payload
            })
            const data = await readResponse(res)
            uploaded = true
            selectedEmoji = data.emoji
            emojisData = emojisData.filter(emoji => emoji.shortcode !== data.emoji.shortcode)
            emojisData.push(data.emoji)
            renderEmojiEditor()
            showToast(existing ? 'emoji image replaced' : 'emoji added', 'success')
        } catch (e) {
            error.textContent = e.message
        } finally {
            busy = false
            submit.textContent = existing ? 'replace image' : 'add emoji'
            setBusy(false)
            if (uploaded || (!selectedEmoji && existing)) closeEmoji()
            renderEmojis()
        }
        if (uploaded) await loadEmojis()
    })
    detail.append(form)
    if (existing) {
        const actions = element('div', 'admin-detail-actions admin-emoji-detail-actions')
        for (const [label, value] of [['copy shortcode', existing.shortcode], ['copy URL', existing.url]]) {
            const button = element('button', '', label)
            button.type = 'button'
            button.addEventListener('click', () => copyToClipboard(value))
            actions.append(button)
        }
        const remove = element('button', 'destructive', 'delete emoji')
        remove.type = 'button'
        remove.addEventListener('click', () => deleteEmoji(existing))
        actions.append(remove)
        detail.append(actions)
    }
}

function setBusy(value) {
    document.querySelectorAll('#admin-emoji-detail button, #admin-emoji-detail input, #admin-emoji-add, #admin-emoji-bulk, #admin-emoji-refresh, #admin-emoji-sync, #admin-emoji-drawer-close')
        .forEach(control => { control.disabled = value })
    detail.setAttribute('aria-busy', String(value))
    renderEmojis()
}

async function deleteEmoji(emoji) {
    if (busy) return
    const confirmed = await showModal({previewUrl: emoji.url, message: 'permanently delete ' + emoji.shortcode
        + '?\n\nthis removes the image from storage. old messages will show the shortcode instead.'})
    if (!confirmed || busy) return
    busy = true
    setBusy(true)
    try {
        const res = await fetch('/admin/emoji/delete', {
            method: 'POST', headers: {'content-type': 'application/json'},
            body: JSON.stringify({shortcode: emoji.shortcode})
        })
        await readResponse(res)
        showToast('emoji deleted', 'success')
        busy = false
        closeEmoji()
        await loadEmojis()
    } catch (e) {
        showToast(e.message, 'error')
    } finally {
        busy = false
        setBusy(false)
    }
}

document.querySelector('#admin-emoji-add').addEventListener('click', () => openEmoji())
document.querySelector('#admin-emoji-bulk').addEventListener('click', () => { if (!busy) bulkInput.click() })
bulkInput.addEventListener('change', () => {
    const files = [...bulkInput.files]
    bulkInput.value = ''
    openBulk(files)
})
document.querySelector('#admin-emoji-refresh').addEventListener('click', loadEmojis)
document.querySelector('#admin-emoji-sync').addEventListener('click', async () => {
    if (busy) return
    busy = true
    setBusy(true)
    try {
        const res = await fetch('/admin/emoji/sync', {
            method: 'POST', headers: {'content-type': 'application/json'},
            body: JSON.stringify({})
        })
        const data = await readResponse(res)
        showToast(data.added || data.removed
            ? 'sync complete: ' + data.added + ' added, ' + data.removed + ' removed'
            : 'sync complete: already up to date', 'success')
        busy = false
        await loadEmojis()
    } catch (e) {
        showToast(e.message, 'error')
    } finally {
        busy = false
        setBusy(false)
    }
})
selectAll.addEventListener('change', () => {
    for (const shortcode of shownShortcodes) {
        if (selectAll.checked) selectedShortcodes.add(shortcode)
        else selectedShortcodes.delete(shortcode)
    }
    renderEmojis()
})
document.querySelector('#admin-emoji-selection-clear').addEventListener('click', () => {
    selectedShortcodes.clear()
    renderEmojis()
})
document.querySelector('#admin-emoji-selection-delete').addEventListener('click', deleteSelected)
document.querySelector('#admin-emoji-drawer-close').addEventListener('click', closeEmoji)
backdrop.addEventListener('click', () => closeEmoji(true))
drawer.addEventListener('cancel', event => { event.preventDefault(); closeEmoji() })
search.addEventListener('input', renderEmojis)
sort.addEventListener('change', renderEmojis)
document.querySelector('#admin-emoji-reset').addEventListener('click', () => {
    search.value = ''
    sort.value = 'newest'
    renderEmojis()
})
socket.on('emojiUpdate', loadEmojis)
socket.on('connect_error', () => showToast('connection lost. use refresh to update the library.', 'error'))
loadEmojis()
