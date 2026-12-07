(() => {
    const colors = [
        { value: '', label: 'default' },
        { value: 'pink', label: 'pink' },
        { value: 'red', label: 'red' },
        { value: 'orange', label: 'orange' },
        { value: 'yellow', label: 'yellow' },
        { value: 'green', label: 'green' },
        { value: 'teal', label: 'teal' },
        { value: 'blue', label: 'blue' },
        { value: 'purple', label: 'purple' },
        { value: 'gray', label: 'gray' },
    ]

    function element(tag, className, text) {
        const node = document.createElement(tag)
        if (className) node.className = className
        if (text !== undefined) node.textContent = text
        return node
    }

    function emoji(value, customEmoji = {}) {
        const wrap = element('span', 'admin-profile-badge-emoji')
        if (Object.hasOwn(customEmoji, value)) {
            const img = element('img')
            img.src = customEmoji[value]
            img.alt = value
            wrap.append(img)
        } else wrap.textContent = value
        return wrap
    }

    function pill(badge, customEmoji = {}) {
        const node = element('span', 'admin-profile-badge-pill')
        node.dataset.badgeColor = badge.color || ''
        const label = String(badge.label || '').replace(/\s+/g, ' ').trim()
        if (badge.emoji && badge.emoji.trim()) node.append(emoji(badge.emoji.trim(), customEmoji))
        node.append(element('span', '', label || 'badge label'))
        node.classList.toggle('empty', !label)
        return node
    }

    function chooseButton(label, onClick) {
        const btn = element('button')
        btn.type = 'button'
        btn.title = label
        btn.setAttribute('aria-label', label)
        btn.addEventListener('click', onClick)
        return btn
    }

    function emojiPicker(customEmoji, onPick) {
        const panel = element('div', 'admin-badge-emoji-picker')
        panel.id = 'admin-badge-emoji-picker'
        panel.setAttribute('role', 'group')
        panel.setAttribute('aria-label', 'choose a badge emoji')
        const shortcodes = Object.keys(customEmoji).sort()
        if (!shortcodes.length) {
            panel.append(element('p', 'admin-badge-emoji-empty', 'no custom emoji yet. type an emoji in the field instead.'))
            return panel
        }
        const search = element('input', 'admin-badge-emoji-search')
        search.id = 'admin-badge-emoji-search'
        search.type = 'search'
        search.placeholder = 'search custom emoji'
        search.autocomplete = 'off'
        search.setAttribute('aria-label', 'search custom emoji')
        const grid = element('div', 'admin-badge-emoji-grid admin-badge-emoji-custom')
        const buttons = shortcodes.map(shortcode => {
            const btn = chooseButton(shortcode, () => onPick(shortcode))
            btn.dataset.focusKey = 'emoji ' + shortcode
            btn.dataset.shortcode = shortcode.toLowerCase()
            btn.append(emoji(shortcode, customEmoji))
            grid.append(btn)
            return btn
        })
        search.addEventListener('input', () => {
            const query = search.value.trim().toLowerCase().replaceAll(':', '')
            for (const btn of buttons) btn.hidden = !!query && !btn.dataset.shortcode.includes(query)
        })
        search.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return
            event.preventDefault()
            buttons.find(btn => !btn.hidden)?.click()
        })
        panel.append(search, grid)
        return panel
    }

    function colorPicker(current, onPick, idPrefix) {
        const group = element('div', 'admin-badge-colors')
        group.setAttribute('role', 'radiogroup')
        group.setAttribute('aria-label', 'badge colour')
        const swatches = colors.map(color => {
            const swatch = chooseButton(color.label, () => {
                select(color.value)
                onPick(color.value)
            })
            swatch.id = idPrefix + '-' + (color.value || 'default')
            swatch.className = 'admin-badge-color'
            swatch.dataset.badgeColor = color.value
            swatch.dataset.value = color.value
            swatch.setAttribute('role', 'radio')
            group.append(swatch)
            return swatch
        })
        function select(value) {
            for (const swatch of swatches) {
                const selected = swatch.dataset.value === value
                swatch.setAttribute('aria-checked', String(selected))
                swatch.tabIndex = selected ? 0 : -1
            }
        }
        group.addEventListener('keydown', event => {
            const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
            if (!step) return
            event.preventDefault()
            const index = swatches.findIndex(swatch => swatch.getAttribute('aria-checked') === 'true')
            const next = swatches[(index + step + swatches.length) % swatches.length]
            next.click()
            next.focus()
        })
        select(colors.some(color => color.value === current) ? current : '')
        return group
    }

    window.AdminBadges = { colors, emoji, pill, emojiPicker, colorPicker }
})()
