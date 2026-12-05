localStorage.removeItem("session");
const socket = io(window.location.origin, {
  withCredentials: true,
  transports: ["websocket"]
});

let availableChannels = ['main']

async function loadChannels() {
  try {
    const res = await fetch('/channels')
    const data = await res.json()
    if (data && data.channels) {
      availableChannels = data.channels.map(ch => ch.name)
      // console.log(availableChannels)
    }
  } catch (e) {
    console.error('failed to load channels:', e)
    showToast('failed to load channels: ' + e.message, 'error')
    availableChannels = ['main']
  }
}

async function loadAnnouncementSettings() {
  try {
    const response = await fetch('/announcement', { cache: 'no-store' });
    const announcement = await response.json();
    if (!announcement.enabled) return;
    document.querySelector('#admin-announcement-message').value = announcement.message || '';
    document.querySelector('#admin-announcement-type').value = announcement.type || 'info';
    document.querySelector('#admin-announcement-color').value = announcement.color || 'pink';
    document.querySelector('#admin-announcement-hideable').checked = !!announcement.hideable;
  } catch (error) {
    showToast('failed to load announcement settings', 'error');
  }
}

document.querySelector('#admin-announcement-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter || document.querySelector('#admin-announcement-form .admin-announcement-save');
  button.disabled = true;
  try {
    const response = await fetch('/admin/announcement', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        message: document.querySelector('#admin-announcement-message').value,
        type: document.querySelector('#admin-announcement-type').value,
        color: document.querySelector('#admin-announcement-color').value,
        hideable: document.querySelector('#admin-announcement-hideable').checked,
      }),
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || 'could not publish announcement');
    showToast('announcement published', 'success');
  } catch (error) {
    showToast(error.message || 'could not publish announcement', 'error');
  } finally {
    button.disabled = false;
  }
});

document.querySelector('#admin-announcement-clear').addEventListener('click', async () => {
  try {
    const response = await fetch('/admin/announcement', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    const data = await response.json();
    if (!response.ok || !data.success) throw new Error(data.error || 'could not remove announcement');
    document.querySelector('#admin-announcement-form').reset();
    showToast('announcement removed', 'success');
  } catch (error) {
    showToast(error.message || 'could not remove announcement', 'error');
  }
});

loadAnnouncementSettings();

loadChannels()

function showModal({ message, withInput = false, withSelect = false, selectOptions = [], defaultValue = '' }) {
  return new Promise((resolve) => {
    const overlay = document.querySelector('#modal-overlay');
    const msgEl = document.querySelector('#modal-message');
    const inputEl = document.querySelector('#modal-input');
    const selectEl = document.querySelector('#modal-select')
    const confirmBtn = document.querySelector('#modal-confirm');
    const cancelBtn = document.querySelector('#modal-cancel');

    msgEl.textContent = message;
    inputEl.style.display = withInput ? "block" : "none";
    inputEl.value = defaultValue;
    selectEl.style.display = withSelect ? 'block' : "none";

    if (withSelect && selectOptions.length > 0) {
      selectEl.innerHTML = selectOptions.map(opt => 
        `<option value="${opt}">${opt}</option>`
      ).join('');
      selectEl.value = defaultValue || selectOptions[0];
    }

    if (window.openAdminModal) window.openAdminModal(overlay);
    else overlay.style.display = "flex";
    if (withInput) inputEl.focus();
    if (withSelect) selectEl.focus();

    let closing = false;
    function cleanUp(result) {
      if (closing) return;
      closing = true;
      const finish = () => {
        overlay.style.display = "none";
        confirmBtn.removeEventListener('click', onConfirm);
        cancelBtn.removeEventListener('click', onCancel);
        if (withInput) inputEl.removeEventListener('keydown', onKey);
        resolve(result);
      };
      if (window.closeAdminModal) window.closeAdminModal(overlay, finish);
      else finish();
    }
    function onConfirm() {
      if (withInput) {
        cleanUp(inputEl.value)
      } else if (withSelect) {
        cleanUp(selectEl.value)
      } else {
        cleanUp(true)
      }
    }
    function onCancel() {
      cleanUp(withInput || withSelect ? null : false);
    }
    function onKey(e) {
      if (e.key === "Enter") {
        e.preventDefault();
        onConfirm();
      } else if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    }
    confirmBtn.addEventListener('click', onConfirm);
    cancelBtn.addEventListener('click', onCancel);
    if (withInput) inputEl.addEventListener("keydown", onKey);
  });
}

function showToast(message, type = 'info') {
  if (window.showAdminToast) return window.showAdminToast(message, type);
  const container = document.querySelector('#toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(10px)';
    toast.style.transition = 'opacity 0.2s, transform 0.2s';
    setTimeout(() => toast.remove(), 200);
  }, 3000);
}

function updateChatMuteStatus(muted) {
  const statusItem = document.querySelector('#chat-mute-status');
  const statusValue = statusItem.querySelector(".admin-status-value");

  if (muted) {
    statusItem.classList.add('active');
    statusItem.classList.remove('inactive');
    statusValue.textContent = 'chat is muted';
  } else {
    statusItem.classList.add('inactive');
    statusItem.classList.remove('active');
    statusValue.textContent = "chat isn't muted";
  }
}

function updateMaintenanceStatus(maintenance, reason, until) {
  const statusItem = document.querySelector('#maintenance-status');
  const statusValue = statusItem.querySelector(".admin-status-value");

  if (maintenance) {
    statusItem.classList.add('active');
    statusItem.classList.remove('inactive');
    const text = reason || 'maintenance mode enabled';
    statusValue.textContent = until
      ? `${text} (ends ${new Date(until).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })})`
      : text;
  } else {
    statusItem.classList.add('inactive');
    statusItem.classList.remove('active');
    statusValue.textContent = 'maintenance mode is disabled';
  }
}

let chatMutedb = false;
let statsDisabled = false;

function updateStatsVisibilityStatus(disabled) {
  statsDisabled = disabled;
  const statusItem = document.querySelector('#stats-visibility-status');
  statusItem.classList.toggle('active', disabled);
  statusItem.classList.toggle('inactive', !disabled);
  statusItem.querySelector('.admin-status-value').textContent = disabled ? 'stats are hidden from users' : 'stats are visible to everyone';
}

socket.on("init", ({ chatMuted, role }) => {
  const isOwner = role === 'owner';
  document.querySelector('#owner-mutechat-btn').hidden = !isOwner;
  document.querySelector('#owner-maintenance-btn').hidden = !isOwner;
  document.querySelector('#owner-stats-btn').hidden = !isOwner;
  document.querySelector('#admin-clear-btn').hidden = !['admin', 'owner'].includes(role);
  chatMutedb = chatMuted;
  updateChatMuteStatus(chatMuted);

  refreshMaintenanceStatus()
    .catch(e => showToast(`failed to fetch maintenance status: ${e}`, "error"));
});

async function refreshMaintenanceStatus() {
  const res = await fetch('/maintenance', { cache: 'no-store' });
  if (!res.ok) throw new Error('failed to fetch maintenance status');
  const data = await res.json();
  updateMaintenanceStatus(data.maintenance, data.reason, data.until);
  return data;
}

socket.on('statsVisibility', (disabled) => updateStatsVisibilityStatus(!!disabled));

socket.on('mutechat', () => {
  chatMutedb = true;
  updateChatMuteStatus(true);
});

socket.on('unmutechat', () => {
  chatMutedb = false;
  updateChatMuteStatus(false);
});

socket.on("status", (statusText) => {
  if (!statusText || statusText.toLowerCase().includes('maintenance')) {
    refreshMaintenanceStatus().catch(() => {});
  }
});

async function loadStats() {
  const refreshButton = document.querySelector('#admin-stats-refresh');
  const updatedLabel = document.querySelector('#admin-stats-updated');
  refreshButton.disabled = true;
  refreshButton.textContent = 'refreshing…';
  try {
    const res = await fetch(`/stats${loadStats.forceRefresh ? '?refresh=1' : ''}`);
    if (!res.ok) throw new Error(`stats request failed (${res.status})`);
    const data = await res.json();
    updateStatsVisibilityStatus(!!data.disabled);

    function formatBytes(bytes) {
      if (bytes === 0) return '0 B';
      const k = 1024;
      const sizes = ["B", "KB", "MB", "GB"];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }

    const rows = [
      ['accounts', data.users.toLocaleString()],
      ['total messages', data.messages.toLocaleString()],
      ['images uploaded', data.uploads.toLocaleString()],
      ['custom emojis', data.emoji.toLocaleString()],
      ['storage used', formatBytes(data.totalSize)],
    ];

    document.querySelector('#admin-stats-grid').innerHTML = rows
      .map(([label, value]) =>
        `<div class="admin-stat-row">
          <span class="admin-stat-label">${label}</span>
          <span class="admin-stat-value">${value}</span>
        </div>`
      )
      .join('');
    const updatedAt = new Date(data.updatedAt);
    updatedLabel.textContent = Number.isNaN(updatedAt.getTime())
      ? 'updated time unavailable'
      : `updated ${updatedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  } catch (e) {
    document.querySelector('#admin-stats-grid').innerHTML =
      '<div class="admin-loading">failed to load stats</div>';
    updatedLabel.textContent = 'refresh failed';
  } finally {
    refreshButton.disabled = false;
    refreshButton.textContent = 'refresh';
    loadStats.forceRefresh = false;
  }
}

async function loadReportOverview() {
  const updatedLabel = document.querySelector('#admin-report-stats-updated');
  try {
    const response = await fetch('/admin/reports/stats', { cache: 'no-store' });
    if (!response.ok) throw new Error(`report stats request failed (${response.status})`);
    const data = await response.json();
    for (const key of ['open', 'resolved', 'dismissed', 'total']) {
      if (!Number.isSafeInteger(data[key]) || data[key] < 0) throw new Error('invalid report stats');
    }
    document.querySelector('#admin-report-open-count').textContent = data.open.toLocaleString();
    document.querySelector('#admin-report-resolved-count').textContent = data.resolved.toLocaleString();
    document.querySelector('#admin-report-dismissed-count').textContent = data.dismissed.toLocaleString();
    document.querySelector('#admin-report-total-count').textContent = data.total.toLocaleString();
    updatedLabel.textContent = `updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  } catch {
    updatedLabel.textContent = 'report stats unavailable';
  }
}

document.querySelector('#admin-stats-refresh').addEventListener('click', () => {
  loadStats.forceRefresh = true;
  loadStats();
});

socket.on('usercount', (count) => {
  document.querySelector('#admin-online-count').textContent = count;
  const label = document.querySelector('.admin-online-count span:last-child');
  label.textContent = count === 1 ? 'user online' : 'users online';
});

loadStats();
loadReportOverview();
window.setInterval(loadReportOverview, 60_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) loadReportOverview();
});

document.querySelector('#owner-mutechat-btn').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const res = await fetch('/admin/mutechat', {
      method: "POST",
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ muted: !chatMutedb }),
    });
    const data = await res.json();
    if (data.success) {
      chatMutedb = data.muted;
      updateChatMuteStatus(data.muted);
      showToast(data.muted ? 'chat muted' : 'chat unmuted', 'success');
    } else {
      showToast('failed to toggle mute', 'error');
    }
  } catch (e) {
    showToast('error: ' + e.message, 'error');
  } finally {
    button.disabled = false;
  }
});

document.querySelector('#owner-stats-btn').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const res = await fetch('/admin/stats-visibility', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ disabled: !statsDisabled }),
    });
    const data = await res.json();
    if (data.success) {
      updateStatsVisibilityStatus(data.disabled);
      showToast(data.disabled ? 'stats hidden from users' : 'stats visible to everyone', 'success');
    } else {
      showToast('failed to toggle stats', 'error');
    }
  } catch (e) {
    showToast('error: ' + e.message, 'error');
  } finally {
    button.disabled = false;
  }
});

const MAINTENANCE_DURATIONS = {
  'no end time': 0,
  '15 minutes': 15,
  '30 minutes': 30,
  '1 hour': 60,
  '2 hours': 120,
  '6 hours': 360
};

document.querySelector('#owner-maintenance-btn').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const status = await refreshMaintenanceStatus();

    let body;
    if (status.maintenance) {
      const choice = await showModal({
        message: 'maintenance is on',
        withSelect: true,
        selectOptions: ['edit reason', 'disable maintenance']
      });
      if (choice === null) return;
      if (choice === 'disable maintenance') {
        body = { reason: '' };
      } else {
        const input = await showModal({ message: 'new maintenance reason', withInput: true, defaultValue: status.reason });
        if (input === null) return;
        const reason = input.trim();
        if (!reason) {
          showToast('enter a reason, or disable maintenance instead', 'error');
          return;
        }
        body = { reason, edit: true };
      }
    } else {
      const input = await showModal({ message: 'maintenance reason', withInput: true });
      if (input === null) return;
      const reason = input.trim();
      if (!reason) {
        showToast('enter a reason to enable maintenance', 'error');
        return;
      }
      const duration = await showModal({
        message: 'end maintenance automatically after',
        withSelect: true,
        selectOptions: Object.keys(MAINTENANCE_DURATIONS)
      });
      if (duration === null) return;
      body = { reason, minutes: MAINTENANCE_DURATIONS[duration] };
    }

    const res = await fetch('/admin/maintenance', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (data.success) {
      updateMaintenanceStatus(data.maintenance, data.reason, data.until);
      const message = !data.maintenance
        ? 'maintenance disabled'
        : body.edit ? `maintenance reason updated: ${data.reason}` : `maintenance on: ${data.reason}`;
      showToast(message, 'success');
    } else {
      showToast(`failed to update maintenance: ${data.error || 'unknown error'}`, 'error');
    }
  } catch (e) {
    showToast('error: ' + e.message, 'error');
  } finally {
    button.disabled = false;
  }
});

document.querySelector('#admin-clear-btn').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  if (button.disabled) return;
  button.disabled = true;
  try {
    const channel = await showModal({
      message: 'select channel to clear:',
      withSelect: true,
      selectOptions: availableChannels,
      defaultValue: 'main'
    });
    if (!channel) return;
    const confirmed = await showModal({
      message: `permanently clear all message history in #${channel}?`,
    });
    if (!confirmed) return;

    const res = await fetch('/admin/clear', {
      method: "POST",
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({channel})
    })
    const data = await res.json()
    if (data.success) {
      showToast(`${channel} has been cleared`, 'success')
    } else {
      showToast('failed to clear channel history', 'error')
    }
  } catch (e) {
    showToast('error: ' + e.message, 'error')
  } finally {
    button.disabled = false;
  }
});

document.querySelector('#admin-refresh-version-btn').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    showToast('refreshing version status...', 'info');
    const res = await fetch('/version?refresh=1');
    if (!res.ok) throw new Error(`version refresh failed (${res.status})`);
    showToast('version status refreshed', 'success');
  } catch (e) {
    showToast('failed to refresh version', 'error');
  } finally {
    button.disabled = false;
  }
});

socket.on('commandError', (msg) => showToast(msg, 'error'));

window.bindVerificationNotifications(socket);
