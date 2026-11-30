const socket = io(window.location.origin, {
    withCredentials: true,
    transports: ['websocket']
})

const drawer = document.querySelector('#admin-catalog-drawer')
const backdrop = document.querySelector('#admin-catalog-drawer-backdrop')
const detail = document.querySelector('#admin-catalog-detail')
const search = document.querySelector('#admin-catalog-search')
const sort = document.querySelector('#admin-catalog-sort')
let catalog = []
let pickLimit = null
let loaded = false
let loadError = ''
let loadRequest = 0
let busy = false
let selected = null
let draft = null
let customEmoji = {}

function element(tag, className, text) {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
}

function icon(name) {
    const glyph = element('i', 'ti ti-' + name)
    glyph.setAttribute('aria-hidden', 'true')
    return glyph
}

function actionButton(label, iconName, onClick, className = '') {
    const btn = element('button', className)
    btn.type = 'button'
    if (iconName) btn.append(icon(iconName), document.createTextNode(' '))
    btn.append(document.createTextNode(label))
    if (onClick) btn.addEventListener('click', onClick)
    return btn
}

function showToast(message, type = 'info') {
    if (window.showAdminToast) return window.showAdminToast(message, type)
    const container = document.querySelector('#toast-container')
    const toast = element('div', 'toast ' + type, message)
    container.append(toast)
    setTimeout(() => toast.remove(), 3000)
}

function confirmModal(message, confirmLabel) {
    return new Promise(resolve => {
        const overlay = document.querySelector('#modal-overlay')
        const confirm = document.querySelector('#modal-confirm')
        const cancel = document.querySelector('#modal-cancel')
        document.querySelector('#modal-message').textContent = message
        confirm.textContent = confirmLabel
        if (window.openAdminModal) window.openAdminModal(overlay)
        else overlay.style.display = 'flex'
        let closing = false
        function finish(value) {
            if (closing) return
            closing = true
            const complete = () => {
                overlay.style.display = 'none'
                confirm.removeEventListener('click', onConfirm)
                cancel.removeEventListener('click', onCancel)
                resolve(value)
            }
            if (window.closeAdminModal) window.closeAdminModal(overlay, complete)
            else complete()
        }
        function onConfirm() { finish(true) }
        function onCancel() { finish(false) }
        confirm.addEventListener('click', onConfirm)
        cancel.addEventListener('click', onCancel)
    })
}

async function readResponse(res) {
    if (res.redirected) {
        window.location.href = '/'
        throw new Error('sign in again to manage badges')
    }
    const data = await res.json()
    if (!res.ok || data.success === false || data.error) throw new Error(data.error || 'request failed')
    return data
}

async function postJson(url, payload) {
    const res = await fetch(url, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload)
    })
    return readResponse(res)
}

function formatDate(timestamp) {
    return timestamp ? new Date(timestamp).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : 'unknown'
}

function holdersText(count) {
    return count === 1 ? '1 person' : count + ' people'
}

async function loadCatalog() {
    const request = ++loadRequest
    try {
        const data = await readResponse(await fetch('/admin/badges/catalog', { credentials: 'same-origin', cache: 'no-store' }))
        if (request !== loadRequest) return
        catalog = data.catalog || []
        pickLimit = data.pickLimit ?? null
        loaded = true
        loadError = ''
        if (selected?.id) {
            const updated = catalog.find(entry => entry.id === selected.id)
            if (updated) selected = updated
            else if (!busy) closeDrawer()
        }
    } catch (error) {
        if (request !== loadRequest) return
        loadError = 'failed to load badges. use refresh to try again.'
        showToast(error.message, 'error')
    }
    renderCatalog()
    if (drawer.open && selected && !busy) renderEditor()
}

function renderCatalog() {
    const list = document.querySelector('#admin-catalog-list')
    const state = document.querySelector('#admin-catalog-state')
    const table = document.querySelector('#admin-catalog-table-wrap')
    const query = search.value.trim().toLowerCase()
    const filtered = catalog.filter(entry => entry.label.toLowerCase().includes(query) || entry.emoji.toLowerCase().includes(query))
        .sort((a, b) => {
            if (sort.value === 'popular' && a.holders !== b.holders) return b.holders - a.holders
            if (sort.value === 'newest' && a.createdAt !== b.createdAt) return b.createdAt - a.createdAt
            return a.label.localeCompare(b.label)
        })
    const focused = document.activeElement?.dataset.catalogOpen
    list.replaceChildren()
    state.hidden = loaded && !loadError && filtered.length > 0
    table.hidden = !state.hidden
    state.textContent = loadError || (!loaded ? 'loading badges…'
        : catalog.length === 0 ? 'no self-assigned badges yet. use add badge to create the first one.'
        : 'no badges match your search.')
    document.querySelector('#admin-catalog-count').textContent = loaded ? 'self-assigned badges (' + catalog.length + ')' : 'self-assigned badges'
    document.querySelector('#admin-catalog-limit').textContent = pickLimit ? 'each person can pick up to ' + pickLimit : ''
    document.querySelector('#admin-catalog-results').textContent = loaded && !loadError ? filtered.length + ' of ' + catalog.length + ' badges' : ''
    document.querySelector('#admin-catalog-reset').hidden = !query && sort.value === 'asc'
    for (const entry of filtered) {
        const row = element('tr', 'admin-directory-row')
        row.classList.toggle('selected', drawer.open && selected?.id === entry.id)
        const badgeCell = element('td')
        badgeCell.append(AdminBadges.pill(entry, customEmoji))
        const holdersCell = element('td', 'admin-catalog-holders', holdersText(entry.holders))
        const actionCell = element('td')
        const open = element('button', 'admin-user-open')
        open.type = 'button'
        open.dataset.catalogOpen = String(entry.id)
        open.setAttribute('aria-label', 'edit ' + entry.label)
        open.append(icon('chevron-right'))
        open.disabled = busy
        open.addEventListener('click', () => openDrawer(entry))
        actionCell.append(open)
        row.append(badgeCell, holdersCell, actionCell)
        row.addEventListener('click', event => {
            if (!busy && !event.target.closest('button')) open.click()
        })
        list.append(row)
    }
    if (focused && !drawer.open) list.querySelector('[data-catalog-open="' + CSS.escape(focused) + '"]')?.focus()
}

function openDrawer(entry = null) {
    if (busy) return
    selected = entry || {}
    draft = { label: entry?.label || '', emoji: entry?.emoji || '', color: entry?.color || '', pickerOpen: false, error: '' }
    renderEditor()
    if (!drawer.open) drawer.show()
    backdrop.hidden = false
    document.body.classList.add('admin-drawer-open')
    renderCatalog()
    document.querySelector('#admin-catalog-label')?.focus()
}

function closeDrawer(animate = false) {
    if (busy || document.querySelector('#modal-overlay').style.display !== 'none') return
    const finish = () => {
        drawer.close()
        backdrop.hidden = true
        document.body.classList.remove('admin-drawer-open')
        selected = null
        draft = null
        renderCatalog()
    }
    if (window.closeAdminDrawer) window.closeAdminDrawer(drawer, finish, animate === true)
    else finish()
}

function renderEditor() {
    const existing = selected?.id ? selected : null
    document.querySelector('#admin-catalog-drawer-title').textContent = existing ? 'edit badge' : 'add badge'
    const form = element('form', 'admin-profile-badge-form admin-catalog-form')
    form.noValidate = true

    const preview = element('div', 'admin-profile-badge-preview')
    preview.setAttribute('aria-hidden', 'true')
    preview.append(element('span', 'admin-profile-badge-preview-label', 'preview'), AdminBadges.pill(draft, customEmoji))

    const labelField = element('label', 'admin-users-filter', 'label')
    const label = element('input')
    label.id = 'admin-catalog-label'
    label.placeholder = 'artist'
    label.maxLength = 32
    label.autocomplete = 'off'
    label.value = draft.label
    labelField.append(label)

    const emojiField = element('div', 'admin-users-filter')
    const emojiLabel = element('label', '', 'emoji (optional)')
    emojiLabel.htmlFor = 'admin-catalog-emoji'
    const emojiRow = element('div', 'admin-profile-badge-emoji-row')
    const emoji = element('input')
    emoji.id = 'admin-catalog-emoji'
    emoji.placeholder = '⭐ or :custom_emoji:'
    emoji.maxLength = 32
    emoji.autocomplete = 'off'
    emoji.value = draft.emoji
    const toggle = element('button', 'admin-profile-badge-emoji-toggle')
    toggle.type = 'button'
    toggle.id = 'admin-catalog-emoji-toggle'
    toggle.setAttribute('aria-controls', 'admin-badge-emoji-picker')
    emojiRow.append(toggle, emoji)
    emojiField.append(emojiLabel, emojiRow)

    const colorField = element('div', 'admin-users-filter')
    colorField.append(element('span', '', 'colour'), AdminBadges.colorPicker(draft.color, value => {
        draft.color = value
        sync()
    }, 'admin-catalog-color'))

    const help = element('p', 'admin-profile-badge-help',
        'people pick these in settings → profile and they show under details on their full profile. editing a badge updates it for everyone who has it.')
    const error = element('p', 'admin-profile-badge-error', draft.error)
    error.setAttribute('role', 'alert')

    const actions = element('div', 'admin-detail-actions')
    const cancel = actionButton('cancel', 'x', () => closeDrawer())
    const submit = actionButton(existing ? 'save changes' : 'add badge', existing ? 'device-floppy' : 'plus', null, 'admin-emoji-primary')
    submit.type = 'submit'
    submit.id = 'admin-catalog-submit'
    actions.append(cancel, submit)

    let picker = null
    function renderToggle() {
        const value = emoji.value.trim()
        toggle.replaceChildren(value ? AdminBadges.emoji(value, customEmoji) : icon('mood-smile'))
        toggle.setAttribute('aria-label', draft.pickerOpen ? 'close emoji picker' : 'choose an emoji')
        toggle.setAttribute('aria-expanded', String(draft.pickerOpen))
    }
    function renderPicker() {
        picker?.remove()
        picker = draft.pickerOpen ? AdminBadges.emojiPicker(customEmoji, value => {
            emoji.value = value
            draft.pickerOpen = false
            sync()
            renderPicker()
            toggle.focus()
        }) : null
        if (picker) emojiField.append(picker)
        if (draft.pickerOpen) form.dataset.handlesEscape = ''
        else delete form.dataset.handlesEscape
        renderToggle()
    }
    function sync() {
        draft.label = label.value
        draft.emoji = emoji.value
        draft.error = ''
        error.textContent = ''
        preview.lastElementChild.replaceWith(AdminBadges.pill(draft, customEmoji))
        submit.disabled = busy || !label.value.trim()
        renderToggle()
    }
    toggle.addEventListener('click', () => {
        draft.pickerOpen = !draft.pickerOpen
        renderPicker()
        if (draft.pickerOpen) (document.querySelector('#admin-badge-emoji-search') || picker?.querySelector('button'))?.focus()
    })
    label.addEventListener('input', sync)
    emoji.addEventListener('input', sync)
    form.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !draft.pickerOpen) return
        event.preventDefault()
        event.stopPropagation()
        draft.pickerOpen = false
        renderPicker()
        toggle.focus()
    })
    form.addEventListener('submit', async event => {
        event.preventDefault()
        if (busy) return
        if (!label.value.trim()) {
            error.textContent = draft.error = 'enter a badge label'
            label.focus()
            return
        }
        busy = true
        submit.disabled = true
        submit.setAttribute('aria-busy', 'true')
        try {
            const payload = { label: label.value, emoji: emoji.value, color: draft.color }
            if (existing) await postJson('/admin/badges/catalog/update', { id: existing.id, ...payload })
            else await postJson('/admin/badges/catalog/add', payload)
            busy = false
            showToast(existing ? 'badge updated' : 'badge added', 'success')
            closeDrawer()
            await loadCatalog()
        } catch (failure) {
            busy = false
            draft.error = failure.message
            error.textContent = failure.message
            submit.disabled = false
            submit.removeAttribute('aria-busy')
            ;(/emoji/.test(failure.message) ? emoji : label).focus()
        }
    })
    submit.disabled = busy || !label.value.trim()
    renderPicker()
    form.append(preview, labelField, emojiField, colorField, help, error, actions)

    const children = [form]
    if (existing) {
        const info = element('section', 'admin-detail-section admin-catalog-info')
        info.append(element('h4', 'admin-detail-section-title', 'details'))
        for (const [name, value] of [['picked by', holdersText(existing.holders)], ['created', formatDate(existing.createdAt)],
            ['last edited', existing.updatedAt ? formatDate(existing.updatedAt) : 'never']]) {
            const field = element('div', 'admin-detail-field')
            field.append(element('span', 'admin-detail-field-label', name), element('span', 'admin-detail-field-value', value))
            info.append(field)
        }
        const remove = actionButton('delete badge', 'trash', () => deleteEntry(existing), 'destructive')
        remove.id = 'admin-catalog-delete'
        const removeRow = element('div', 'admin-detail-actions admin-emoji-detail-actions')
        removeRow.append(remove)
        info.append(removeRow)
        children.push(info)
    }
    detail.replaceChildren(...children)
}

async function deleteEntry(entry) {
    if (busy) return
    const message = 'delete the "' + entry.label + '" badge?' + (entry.holders
        ? '\n\nit will be removed from ' + holdersText(entry.holders) + ' who picked it.' : '')
    if (!await confirmModal(message, 'delete badge') || busy) return
    busy = true
    try {
        const data = await postJson('/admin/badges/catalog/delete', { id: entry.id })
        busy = false
        showToast(data.removedFrom ? 'badge deleted and removed from ' + holdersText(data.removedFrom) : 'badge deleted', 'success')
        closeDrawer()
        await loadCatalog()
    } catch (error) {
        busy = false
        showToast(error.message, 'error')
    }
}

document.querySelector('#admin-catalog-add').addEventListener('click', () => openDrawer())
document.querySelector('#admin-catalog-refresh').addEventListener('click', loadCatalog)
document.querySelector('#admin-catalog-drawer-close').addEventListener('click', () => closeDrawer())
backdrop.addEventListener('click', () => closeDrawer(true))
drawer.addEventListener('cancel', event => { event.preventDefault(); closeDrawer() })
search.addEventListener('input', renderCatalog)
sort.addEventListener('change', renderCatalog)
document.querySelector('#admin-catalog-reset').addEventListener('click', () => {
    search.value = ''
    sort.value = 'asc'
    renderCatalog()
})
for (const name of ['emoji', 'emojiUpdate']) {
    socket.on(name, map => {
        customEmoji = map && typeof map === 'object' ? map : {}
        renderCatalog()
        if (drawer.open && draft && !busy) renderEditor()
    })
}
socket.on('badgeCatalog', () => loadCatalog())
socket.on('connect_error', () => showToast('connection lost. use refresh to update the list.', 'error'))
loadCatalog()
