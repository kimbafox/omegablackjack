'use strict';

function validAmount(value) {
  return (typeof value === 'string' && /^-?\d+$/.test(value)) ||
    (typeof value === 'number' && Number.isSafeInteger(value));
}

window.loadOmegaAccount = async function () {
  const status = document.getElementById('accountStatus');
  const login = document.getElementById('loginPanel');
  const logout = document.getElementById('logout');
  const wallet = document.getElementById('wallet');
  const refresh = document.getElementById('refreshWallet');
  const movements = document.getElementById('walletMovements');
  const summaryBalance = document.getElementById('summaryBalance');
  login.hidden = true;
  logout.hidden = true;
  wallet.hidden = true;
  summaryBalance.textContent = '—';
  refresh.disabled = true;
  status.textContent = 'Comprobando sesión...';
  try {
    const sessionResponse = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' });
    if (sessionResponse.status === 401 || sessionResponse.status === 403) {
      status.textContent = 'Inicia sesión para consultar tu billetera.';
      login.hidden = false;
      return false;
    }
    if (!sessionResponse.ok) throw new Error('No se pudo comprobar la sesión.');
    const session = await sessionResponse.json();
    const user = session && Object.prototype.hasOwnProperty.call(session, 'user') ? session.user : session;
    if (user === null) {
      status.textContent = 'Inicia sesión para consultar tu billetera.';
      login.hidden = false;
      return false;
    }
    if (!user || typeof user !== 'object' || typeof user.id !== 'string' || !user.id) {
      throw new Error('La respuesta de sesión no tiene el formato esperado.');
    }
    logout.hidden = false;
    const dailyResponse = await fetch('/api/profile/daily', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store'
    });
    if (dailyResponse.status === 401 || dailyResponse.status === 403) {
      status.textContent = 'Tu sesión ha caducado. Inicia sesión de nuevo.';
      login.hidden = false;
      logout.hidden = true;
      return false;
    }
    let daily;
    let dailyWarning = '';
    if (dailyResponse.status === 409) {
      const error = await dailyResponse.json();
      dailyWarning = error.error || 'No se pudo añadir el regalo diario.';
    } else {
      if (!dailyResponse.ok) throw new Error('No se pudo comprobar el regalo diario.');
      daily = await dailyResponse.json();
      if (typeof daily.claimed !== 'boolean') throw new Error('La respuesta del regalo diario no tiene el formato esperado.');
    }
    const response = await fetch('/api/profile/wallet', { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401 || response.status === 403) {
      status.textContent = 'Tu sesión ha caducado. Inicia sesión de nuevo.';
      login.hidden = false;
      logout.hidden = true;
      return false;
    }
    if (!response.ok) throw new Error('No se pudo consultar la billetera.');
    const data = await response.json();
    if (!data || !validAmount(data.balance) || !Array.isArray(data.movements)) {
      throw new Error('La respuesta de la billetera no tiene el formato esperado.');
    }
    document.getElementById('walletBalance').textContent = String(data.balance);
    summaryBalance.textContent = String(data.balance);
    movements.replaceChildren();
    if (!data.movements.length) {
      const item = document.createElement('li');
      item.textContent = 'Sin movimientos.';
      movements.append(item);
    }
    for (const movement of data.movements.slice(0, 10)) {
      if (!movement || !validAmount(movement.amount) ||
          typeof movement.reason !== 'string' || typeof movement.date !== 'string') {
        throw new Error('La respuesta de movimientos no tiene el formato esperado.');
      }
      const item = document.createElement('li');
      const description = document.createElement('span');
      description.className = 'movement-description';
      const reason = document.createElement('span');
      reason.className = 'movement-reason';
      reason.textContent = movement.reason;
      const date = document.createElement('time');
      date.dateTime = movement.date;
      const parsed = new Date(movement.date);
      date.textContent = Number.isNaN(parsed.getTime()) ? movement.date : parsed.toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' });
      description.append(reason, date);
      const amount = document.createElement('strong');
      const positive = BigInt(movement.amount) > 0n;
      amount.className = positive ? 'movement-amount credit' : 'movement-amount debit';
      amount.textContent = (positive ? '+' : '') + String(movement.amount);
      item.append(description, amount);
      movements.append(item);
    }
    status.textContent = dailyWarning || (daily.claimed ? '¡Recibiste 20 OmegaCoin de regalo diario!' : 'Sesión activa.');
    wallet.hidden = false;
    return true;
  } catch (error) {
    console.error('Error al consultar la cuenta:', error);
    summaryBalance.textContent = '—';
    status.textContent = error instanceof Error ? error.message : 'Error al consultar la cuenta.';
    return false;
  } finally {
    refresh.disabled = false;
  }
};

window.initOmegaLogin = function (refreshAccount) {
  const status = document.getElementById('accountStatus');
  const googleStatus = document.getElementById('googleStatus');
  const form = document.getElementById('loginForm');
  let busy = false;

  async function submit(url, payload) {
    if (busy) return;
    busy = true;
    try {
      const response = await fetch(url, {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'No se pudo iniciar sesión.');
      form.reset();
      await refreshAccount();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'No se pudo iniciar sesión.';
    } finally {
      busy = false;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    submit('/api/auth/login', { email: form.elements.email.value, password: form.elements.password.value });
  });
  document.getElementById('logout').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('No se pudo cerrar la sesión.');
      await refreshAccount();
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'No se pudo cerrar la sesión.';
    } finally {
      busy = false;
    }
  });

  (async () => {
    try {
      const response = await fetch('/api/auth/config', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Google no está disponible.');
      const config = await response.json();
      if (!config.googleClientId) throw new Error('Google no está configurado.');
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.onload = () => {
        if (!window.google || !window.google.accounts || !window.google.accounts.id) {
          googleStatus.textContent = 'No se pudo cargar el inicio de sesión con Google.';
          return;
        }
        window.google.accounts.id.initialize({
          client_id: config.googleClientId,
          callback: result => submit('/api/auth/google', { credential: result.credential })
        });
        window.google.accounts.id.renderButton(document.getElementById('googleSignIn'), { theme: 'outline', size: 'large' });
      };
      script.onerror = () => { googleStatus.textContent = 'No se pudo cargar el inicio de sesión con Google.'; };
      document.head.append(script);
    } catch (error) {
      googleStatus.textContent = error instanceof Error ? error.message : 'Google no está disponible.';
    }
  })();
};
