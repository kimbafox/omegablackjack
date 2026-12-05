'use strict';

window.loadOmegaAccount = async function () {
  const status = document.getElementById('accountStatus');
  const login = document.getElementById('loginLink');
  const wallet = document.getElementById('wallet');
  const refresh = document.getElementById('refreshWallet');
  const movements = document.getElementById('walletMovements');
  login.hidden = true;
  wallet.hidden = true;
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
    const response = await fetch('/api/profile/wallet', { credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 401 || response.status === 403) {
      status.textContent = 'Tu sesión ha caducado. Inicia sesión de nuevo.';
      login.hidden = false;
      return false;
    }
    if (!response.ok) throw new Error('No se pudo consultar la billetera.');
    const data = await response.json();
    if (!data || !['string', 'number'].includes(typeof data.balance) ||
        !/^-?\d+(?:\.\d+)?$/.test(String(data.balance)) || !Array.isArray(data.movements)) {
      throw new Error('La respuesta de la billetera no tiene el formato esperado.');
    }
    document.getElementById('walletBalance').textContent = String(data.balance);
    movements.replaceChildren();
    if (!data.movements.length) {
      const item = document.createElement('li');
      item.textContent = 'Sin movimientos.';
      movements.append(item);
    }
    for (const movement of data.movements) {
      if (!movement || !['string', 'number'].includes(typeof movement.amount) ||
          !/^-?\d+(?:\.\d+)?$/.test(String(movement.amount)) ||
          typeof movement.reason !== 'string' || typeof movement.created_at !== 'string') {
        throw new Error('La respuesta de movimientos no tiene el formato esperado.');
      }
      const item = document.createElement('li');
      item.textContent = `${movement.created_at} — ${movement.amount} — ${movement.reason}`;
      movements.append(item);
    }
    status.textContent = 'Sesión activa. El juego no modifica tu saldo.';
    wallet.hidden = false;
    return true;
  } catch (error) {
    console.error('Error al consultar la cuenta:', error);
    status.textContent = error instanceof Error ? error.message : 'Error al consultar la cuenta.';
    return false;
  } finally {
    refresh.disabled = false;
  }
};
