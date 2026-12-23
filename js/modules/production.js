const ProductionModule = (() => {

  const MASA_G = { grande: 900, mediana: 450, chica: 280 };
  const MASA_POR_BOLSA   = 1910;
  const HARINA_POR_BOLSA = 1000;

  const _PROMOS_JSON = 'https://raw.githubusercontent.com/sofivogelman/focacciapanel/main/promos.json';
  let   _promosCache = [];
  (async () => {
    try {
      const d = await fetch(_PROMOS_JSON + '?t=' + Date.now()).then(r => r.json());
      _promosCache = (d.promos || []).filter(p => p.active);
    } catch(e) {}
  })();

  function tieneRegalo(flavor) {
    const f = (flavor || '').toLowerCase();
    return f.includes('regalo') && !f.includes('sin individual') && !f.includes('romero');
  }

  // Normaliza un nombre: minúsculas, sin tildes, "×" como "x"
  function norm(s) {
    return (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/×/g, 'x').trim();
  }

  // Tamaño de un formato por su nombre — nombres actuales (La mía / La tuya / La de todos)
  // y anteriores (Capri, Amalfi, Puglia, Individual, Familiar, Enzo, Dibu, Messi)
  function tamanoFormato(formatName) {
    const n = norm(formatName);
    if (n.includes('la de todos') || n.includes('31x21') || n.includes('puglia') || n.includes('familiar') || n.includes('messi')) return 'grande';
    if (n.includes('la tuya') || n.includes('la nuestra') || n.includes('17x13') || n.includes('amalfi') || n.includes('dibu')) return 'mediana';
    if (n.includes('la mia') || n.includes('15x12') || n.includes('capri') || n.includes('individual') || n.includes('enzo')) return 'chica';
    if (n.includes('17')) return 'mediana';
    return null;
  }

  // Devuelve gramos para un nombre de formato — compatible con nombres viejos y nuevos
  function getMasaGrams(formatName) {
    const stored = Store.formats.where(f => norm(f.name) === norm(formatName))[0];
    if (stored?.grams) return stored.grams;
    const t = tamanoFormato(formatName);
    return t ? MASA_G[t] : 0;
  }

  // Gramos para un ítem de pedido — maneja formatos normales Y promos
  function getMasaParaItem(formatName) {
    const base = getMasaGrams(formatName);
    if (base) return base;
    const fn = (formatName || '').toLowerCase();
    const matchPromo = p => {
      const pn = (p.name || '').toLowerCase();
      return pn && (pn === fn || fn.startsWith(pn) || pn.startsWith(fn));
    };
    const promo = Store.promos.where(p => p.name === formatName)[0]
               || _promosCache.find(p => p.name === formatName)
               || Store.promos.all().find(matchPromo)
               || _promosCache.find(matchPromo);
    if (!promo) return 0;
    if (promo.grams) return promo.grams;
    return (promo.items || []).reduce((s, pi) => s + getMasaGrams(pi.format) * (pi.qty || 1), 0);
  }

  // ─── Masa total acumulada en el log ──────────────────────────────────────────
  function getMasaTotal() {
    return Store.masaLog.all().reduce((s, l) => s + (l.grams || 0), 0);
  }

  // Fecha local del registro más antiguo en masaLog (YYYY-MM-DD), o null si no hay registros
  function getTrackingStart() {
    const logs = Store.masaLog.all();
    if (!logs.length) return null;
    const earliest = logs.reduce((min, l) => Math.min(min, l.createdAt || 0), Infinity);
    const d = new Date(earliest);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }

  // Devuelve el nombre de formato o promo a usar para el cálculo de masa
  function resolveFormatKey(item) {
    return (item.format || '').toLowerCase() === 'promo' ? (item.flavor || '') : (item.format || '');
  }

  // ─── Gramos de masa para un conjunto de pedidos ───────────────────────────────
  function masaDeOrders(orders) {
    let g = 0;
    orders.forEach(o => {
      (o.items || []).forEach(item => {
        const qty = item.qty || 1;
        const key = resolveFormatKey(item);
        g += qty * getMasaParaItem(key);
        if (tamanoFormato(item.format) === 'grande' && tieneRegalo(item.flavor)) {
          g += qty * MASA_G.chica;
        }
      });
    });
    return g;
  }

  // ─── Pedidos activos agrupados por fecha de entrega ──────────────────────────
  function getPedidosPorFecha() {
    const active = Store.orders.where(o =>
      o.status !== 'cancelado' && o.status !== 'entregado'
    );
    const byDate = {};
    active.forEach(order => {
      const date = order.deliveryDate || order.date || '—';
      if (!byDate[date]) byDate[date] = { pedidos: [], grams: 0 };
      byDate[date].pedidos.push(order);
      (order.items || []).forEach(item => {
        const qty = item.qty || 1;
        const key = resolveFormatKey(item);
        byDate[date].grams += qty * getMasaParaItem(key);
        if (tamanoFormato(item.format) === 'grande' && tieneRegalo(item.flavor)) {
          byDate[date].grams += qty * MASA_G.chica;
        }
      });
    });
    return Object.entries(byDate)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, d]) => ({ date, ...d }));
  }

  function toBolsas(grams) { return Math.ceil(grams / MASA_POR_BOLSA); }

  function fmtDate(str) {
    if (!str || str === '—') return str;
    try {
      return new Date(str + 'T12:00:00').toLocaleDateString('es-AR', {
        weekday: 'long', day: 'numeric', month: 'long',
      });
    } catch { return str; }
  }

  // ─── Render principal ─────────────────────────────────────────────────────────
  function render(container) {
    const masaTotal     = getMasaTotal();
    const trackingStart = getTrackingStart();
    const masaConsumida = trackingStart
      ? masaDeOrders(Store.orders.where(o => o.status === 'entregado' && (o.deliveryDate || o.date || '') >= trackingStart))
      : 0;
    const masaComprometida = masaDeOrders(Store.orders.where(o => o.status !== 'cancelado' && o.status !== 'entregado'));
    const masaEnStock      = masaTotal - masaConsumida;   // lo que físicamente queda
    const masaLibre        = masaEnStock - masaComprometida; // libre para nuevos pedidos
    const deficit          = masaLibre < 0;
    const bolsasFaltan     = deficit ? toBolsas(Math.abs(masaLibre)) : 0;
    const porFecha         = getPedidosPorFecha();

    const fmtBolsas = g => {
      if (g <= 0) return '0';
      const b = g / MASA_POR_BOLSA;
      return b % 1 === 0 ? b.toString() : b.toFixed(1);
    };

    container.innerHTML = `
      <div class="fade-in">
        <div class="page-header d-flex items-center justify-between">
          <div>
            <h1 class="page-title">Producción</h1>
            <p class="page-subtitle">Stock de masa · bolsas de 1kg harina</p>
          </div>
          <div style="display:flex;gap:var(--space-2)">
            <button class="btn btn-secondary" onclick="ProductionModule.openAjusteModal()">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              Ajustar stock
            </button>
            <button class="btn btn-primary" onclick="ProductionModule.openMasaModal()">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14"/><path d="M5 12h14"/></svg>
              Registrar masa hecha
            </button>
          </div>
        </div>

        ${renderAPreparar(masaEnStock, masaComprometida, porFecha)}

        ${renderParaHacer()}

        <!-- Resumen stock -->
        <div class="card" style="margin-bottom:var(--space-4)">
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:var(--space-4);padding:var(--space-2) 0">
            <div>
              <div class="stat-label">En stock</div>
              <div class="stat-value" style="font-size:var(--text-2xl)">${fmtBolsas(masaEnStock)} bolsas</div>
              <div class="stat-meta">${masaEnStock}g · ${fmtBolsas(masaConsumida)} usadas en entregas</div>
            </div>
            <div>
              <div class="stat-label">Comprometida</div>
              <div class="stat-value" style="font-size:var(--text-2xl)">${fmtBolsas(masaComprometida)} bolsas</div>
              <div class="stat-meta">${masaComprometida}g · ${porFecha.length} fecha${porFecha.length !== 1 ? 's' : ''} activa${porFecha.length !== 1 ? 's' : ''}</div>
            </div>
            <div>
              <div class="stat-label">Libre</div>
              <div class="stat-value" style="font-size:var(--text-2xl);color:${deficit ? 'var(--color-danger)' : masaLibre === 0 && masaEnStock > 0 ? 'var(--color-warning)' : 'var(--color-success)'}">
                ${deficit ? '−' + fmtBolsas(Math.abs(masaLibre)) : fmtBolsas(masaLibre)} bolsas
              </div>
              <div class="stat-meta">${deficit ? Math.abs(masaLibre) + 'g de déficit' : masaLibre + 'g disponibles'}</div>
            </div>
          </div>

          ${deficit ? '' : masaEnStock > 0 ? `
            <div style="margin-top:var(--space-4);background:var(--color-success-bg,#edf5ea);border-radius:var(--radius-sm);padding:var(--space-3) var(--space-4)">
              <div style="font-size:var(--text-sm);font-weight:500;color:var(--color-success)">✓ Masa suficiente para todos los pedidos activos</div>
            </div>
          ` : `
            <div style="margin-top:var(--space-4);background:var(--color-bg);border-radius:var(--radius-sm);padding:var(--space-3) var(--space-4)">
              <div style="font-size:var(--text-sm);color:var(--color-text-muted)">Registrá la masa que hiciste para llevar el stock.</div>
            </div>
          `}
        </div>

        <!-- Pedidos que cuentan en "comprometida" -->
        ${renderPedidosComprometidos()}

        <!-- Historial de masa -->
        ${renderMasaLog()}
      </div>
    `;
  }

  // ─── Masa a preparar ──────────────────────────────────────────────────────────
  const NOMBRE_TAMANO = { grande: 'La de todos', mediana: 'La tuya', chica: 'La mía' };

  function kg(g) {
    return (g / 1000).toLocaleString('es-AR', { maximumFractionDigits: 2 }) + ' kg';
  }

  // Cuenta focaccias por tamaño en un conjunto de pedidos
  function contarFocaccias(pedidos) {
    const c = { grande: 0, mediana: 0, chica: 0 };
    let otras = 0;
    pedidos.forEach(o => (o.items || []).forEach(item => {
      const qty = item.qty || 1;
      const t = tamanoFormato(resolveFormatKey(item)) || tamanoFormato(item.format);
      if (t) c[t] += qty; else otras += qty;
      if (t === 'grande' && tieneRegalo(item.flavor)) c.chica += qty;
    }));
    const partes = ['grande', 'mediana', 'chica']
      .filter(t => c[t] > 0)
      .map(t => `${c[t]} ${NOMBRE_TAMANO[t]}`);
    if (otras) partes.push(`${otras} promo${otras !== 1 ? 's' : ''}`);
    return partes.join(' · ') || '—';
  }

  function renderAPreparar(masaEnStock, masaComprometida, porFecha) {
    const aHacer = Math.max(0, masaComprometida - Math.max(0, masaEnStock));

    if (masaComprometida <= 0) {
      return `
        <div class="card" style="margin-bottom:var(--space-4)">
          <div class="stat-label">Masa a preparar</div>
          <div style="font-size:var(--text-lg);font-weight:600;margin-top:var(--space-1)">No hay pedidos activos: no tenés que hacer masa por ahora.</div>
        </div>`;
    }

    if (aHacer === 0) {
      return `
        <div class="card" style="margin-bottom:var(--space-4);border-color:var(--color-success)">
          <div class="stat-label">Masa a preparar</div>
          <div style="font-size:var(--text-lg);font-weight:600;color:var(--color-success);margin-top:var(--space-1)">✓ No tenés que hacer más masa: te alcanza para todos los pedidos.</div>
        </div>`;
    }

    const bolsas = toBolsas(aHacer);
    const harina = bolsas * HARINA_POR_BOLSA;
    const descontoStock = masaEnStock > 0;

    // Acumulado por fecha de entrega, descontando lo que ya hay en stock
    let acumulado = 0;
    const filas = porFecha.map(d => {
      acumulado += d.grams;
      const faltaHastaAca = Math.max(0, acumulado - Math.max(0, masaEnStock));
      const fecha = d.date && d.date !== '—'
        ? new Date(d.date + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'short', day: 'numeric', month: 'short' })
        : 'Sin fecha';
      return `
        <tr>
          <td style="white-space:nowrap;font-weight:500">${fecha}</td>
          <td class="text-sm text-secondary">${contarFocaccias(d.pedidos)}</td>
          <td style="white-space:nowrap;text-align:right">${d.grams.toLocaleString('es-AR')} g</td>
          <td style="white-space:nowrap;text-align:right;font-weight:600">${faltaHastaAca > 0 ? toBolsas(faltaHastaAca) + ' bolsa' + (toBolsas(faltaHastaAca) !== 1 ? 's' : '') : '✓'}</td>
        </tr>`;
    }).join('');

    return `
      <div class="card" style="margin-bottom:var(--space-4);border:2px solid var(--color-accent, var(--color-danger))">
        <div class="stat-label">Masa a preparar</div>
        <div style="display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:var(--space-4);margin-top:var(--space-2)">
          <div>
            <div style="font-size:var(--text-4xl);font-weight:700;line-height:1.1;color:var(--color-accent, var(--color-danger))">
              ${bolsas} bolsa${bolsas !== 1 ? 's' : ''}
            </div>
            <div style="font-size:var(--text-base);margin-top:var(--space-1)">
              = <strong>${kg(harina)} de harina</strong> · ${aHacer.toLocaleString('es-AR')} g de masa
            </div>
            <div class="stat-meta" style="margin-top:var(--space-1)">
              ${descontoStock ? `Ya descontados los ${masaEnStock.toLocaleString('es-AR')} g que tenés en stock.` : 'Para cubrir todos los pedidos activos.'}
            </div>
          </div>
          <button class="btn btn-primary" onclick="ProductionModule.openMasaModal()">Ya la hice: registrar</button>
        </div>

        <div class="table-wrapper" style="margin-top:var(--space-4);overflow-x:auto">
          <table class="table">
            <thead>
              <tr>
                <th>Entrega</th>
                <th>Focaccias</th>
                <th style="text-align:right">Masa</th>
                <th style="text-align:right" title="Bolsas a tener hechas para llegar a esa fecha">Bolsas hasta ese día</th>
              </tr>
            </thead>
            <tbody>${filas}</tbody>
          </table>
        </div>
      </div>`;
  }

  // ─── Para hacer: marcar focaccias listas por producto ────────────────────────
  // Cada ítem de pedido guarda readyQty (cuántas unidades ya están hechas).
  // Al marcar por producto, las unidades se asignan al pedido más antiguo primero.

  function productoKey(item) {
    return norm(item.format || '') + '|' + norm(item.flavor || item.name || '');
  }

  function productoLabel(item) {
    if (item.format && item.flavor) return `${item.format} · ${item.flavor}`;
    return item.flavor || item.format || item.name || '—';
  }

  // Agrupa por fecha de entrega y, dentro, por producto (formato + sabor)
  function getParaHacer() {
    const activos = Store.orders
      .where(o => o.status !== 'cancelado' && o.status !== 'entregado')
      .sort((a, b) => (a.deliveryDate || a.date || '').localeCompare(b.deliveryDate || b.date || '') || a.id - b.id);

    const porFecha = {};
    activos.forEach(o => {
      const date = o.deliveryDate || o.date || '—';
      if (!porFecha[date]) porFecha[date] = {};
      (o.items || []).forEach((item, idx) => {
        const k = productoKey(item);
        const g = porFecha[date][k] || (porFecha[date][k] = { key: k, label: productoLabel(item), total: 0, listas: 0, clientes: [], refs: [] });
        const qty = item.qty || 1;
        g.total  += qty;
        g.listas += Math.min(item.readyQty || 0, qty);
        if (o.clientName && !g.clientes.includes(o.clientName)) g.clientes.push(o.clientName);
        g.refs.push({ orderId: o.id, idx });
      });
    });

    return Object.keys(porFecha).sort().map(date => ({
      date,
      productos: Object.values(porFecha[date]).sort((a, b) => a.label.localeCompare(b.label, 'es')),
    }));
  }

  // Ajusta el estado del pedido según cuántas focaccias tiene listas
  function syncOrderStatus(orderId) {
    const o = Store.orders.find(orderId);
    if (!o || o.status === 'entregado' || o.status === 'cancelado') return;
    const items  = o.items || [];
    const total  = items.reduce((s, i) => s + (i.qty || 1), 0);
    const listas = items.reduce((s, i) => s + Math.min(i.readyQty || 0, i.qty || 1), 0);

    let status = o.status;
    if (total > 0 && listas >= total) status = 'listo';
    else if (listas > 0)              status = 'en_preparacion';
    else if (o.status === 'listo')    status = 'en_preparacion';   // se desmarcó todo

    if (status !== o.status) {
      Store.orders.update(orderId, { status });
      if (status === 'en_preparacion' && !o.inventoryDeducted && typeof OrdersModule !== 'undefined' && OrdersModule.deductToppings) {
        OrdersModule.deductToppings(Store.orders.find(orderId));
      }
    }
  }

  // delta: +1 / -1 / 'all' / 'none'
  function marcarProducto(date, key, delta) {
    const grupo = getParaHacer().find(d => d.date === date)?.productos.find(p => p.key === key);
    if (!grupo) return;
    let pendiente = delta === 'all' ? grupo.total : delta === 'none' ? grupo.total : Math.abs(delta);
    const sumar   = delta === 'all' || delta > 0;
    const refs    = sumar ? grupo.refs : grupo.refs.slice().reverse();
    const tocados = new Set();

    refs.forEach(({ orderId, idx }) => {
      if (pendiente <= 0) return;
      const o = Store.orders.find(orderId);
      if (!o || !o.items || !o.items[idx]) return;
      const items = o.items.map(i => ({ ...i }));
      const it    = items[idx];
      const qty   = it.qty || 1;
      const ready = Math.min(it.readyQty || 0, qty);
      const mover = sumar ? Math.min(qty - ready, pendiente) : Math.min(ready, pendiente);
      if (mover <= 0) return;
      it.readyQty = sumar ? ready + mover : ready - mover;
      pendiente  -= mover;
      Store.orders.update(orderId, { items });
      tocados.add(orderId);
    });

    tocados.forEach(syncOrderStatus);
    render(document.getElementById('pageContent'));
  }

  function renderParaHacer() {
    const dias = getParaHacer();
    if (!dias.length) return '';

    const totalUnidades = dias.reduce((s, d) => s + d.productos.reduce((a, p) => a + p.total, 0), 0);
    const totalListas   = dias.reduce((s, d) => s + d.productos.reduce((a, p) => a + p.listas, 0), 0);
    const esc = v => String(v).replace(/&/g, '&amp;').replace(/'/g, '&#39;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

    const bloques = dias.map(d => {
      const fecha = d.date && d.date !== '—'
        ? new Date(d.date + 'T12:00:00').toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })
        : 'Sin fecha';
      const filas = d.productos.map(p => {
        const done  = p.listas >= p.total;
        const args  = `'${esc(d.date)}','${esc(p.key)}'`;
        return `
          <div class="ph-row${done ? ' ph-done' : ''}">
            <div class="ph-info">
              <div class="ph-name">${done ? '✓ ' : ''}${esc(p.label)}</div>
              <div class="ph-clients">${esc(p.clientes.join(', '))}</div>
            </div>
            <div class="ph-count" aria-live="polite"><strong>${p.listas}</strong> de ${p.total} lista${p.total !== 1 ? 's' : ''}</div>
            <div class="ph-actions">
              <button class="btn btn-secondary btn-sm" onclick="ProductionModule.marcarProducto(${args}, -1)" ${p.listas === 0 ? 'disabled' : ''} aria-label="Desmarcar una ${esc(p.label)}">−1</button>
              <button class="btn btn-primary btn-sm" onclick="ProductionModule.marcarProducto(${args}, 1)" ${done ? 'disabled' : ''} aria-label="Marcar una ${esc(p.label)} como lista">+1 lista</button>
              ${done
                ? `<button class="btn btn-ghost btn-sm" onclick="ProductionModule.marcarProducto(${args}, 'none')">Desmarcar todas</button>`
                : `<button class="btn btn-ghost btn-sm" onclick="ProductionModule.marcarProducto(${args}, 'all')">Todas listas</button>`}
            </div>
          </div>`;
      }).join('');
      return `
        <div class="ph-day">
          <div class="ph-day-title">${fecha}</div>
          ${filas}
        </div>`;
    }).join('');

    return `
      <div class="card" style="margin-bottom:var(--space-4)">
        <div class="card-header">
          <div>
            <div class="card-title">Para hacer</div>
            <div class="card-subtitle">Marcá las focaccias a medida que las terminás · ${totalListas} de ${totalUnidades} listas</div>
          </div>
        </div>
        ${bloques}
      </div>`;
  }

  // ─── Pedidos contados en masa comprometida ───────────────────────────────────
  function renderPedidosComprometidos() {
    const STATUS_LABEL = {
      pendiente:      ['badge-warning',  'Pendiente'],
      en_preparacion: ['badge-info',     'En preparación'],
      listo:          ['badge-primary',  'Listo'],
    };

    const activos = Store.orders
      .where(o => o.status !== 'cancelado' && o.status !== 'entregado')
      .sort((a, b) => (a.deliveryDate || a.date || '').localeCompare(b.deliveryDate || b.date || ''));

    if (!activos.length) return '';

    const rows = activos.map(o => {
      const masaO = masaDeOrders([o]);
      const [badgeCls, badgeLabel] = STATUS_LABEL[o.status] || ['badge-default', o.status];
      const itemsStr = (o.items || [])
        .map(i => {
          const key = resolveFormatKey(i);
          return `${i.qty||1}× ${key || i.name || '?'}`;
        })
        .join(', ') || '—';
      const entrega = o.deliveryDate
        ? new Date(o.deliveryDate + 'T12:00:00').toLocaleDateString('es-AR', { day:'numeric', month:'short' })
        : '—';

      return `
        <div style="display:flex;align-items:center;gap:var(--space-3);padding:var(--space-3) 0;border-bottom:var(--border-light)">
          <div style="flex:1;min-width:0">
            <div style="display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap">
              <span style="font-size:var(--text-sm);font-weight:500">${o.clientName || '—'}</span>
              <span class="badge ${badgeCls}" style="font-size:10px">${badgeLabel}</span>
            </div>
            <div style="font-size:var(--text-xs);color:var(--color-text-muted);margin-top:2px">
              Entrega: ${entrega} · ${itemsStr} · <strong>${masaO}g</strong>
            </div>
          </div>
          <button class="btn btn-xs btn-secondary" onclick="ProductionModule.marcarEntregado(${o.id})" title="Marcar como entregado">
            Entregado ✓
          </button>
        </div>
      `;
    }).join('');

    return `
      <div class="card" style="margin-bottom:var(--space-4)">
        <div class="card-header">
          <div>
            <div class="card-title">Pedidos contados en masa comprometida</div>
            <div class="card-subtitle">Estos ${activos.length} pedido${activos.length !== 1 ? 's' : ''} no están marcados como entregados ni cancelados</div>
          </div>
        </div>
        <div>${rows}</div>
      </div>
    `;
  }

  function renderMasaLog() {
    const logs = Store.masaLog.all()
      .slice()
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (!logs.length) return '';

    const rows = logs.map(l => {
      const bolsas = l.bolsas != null ? l.bolsas : Math.round(l.grams / MASA_POR_BOLSA * 10) / 10;
      const fecha  = l.createdAt
        ? new Date(l.createdAt).toLocaleDateString('es-AR', { day: 'numeric', month: 'short', year: '2-digit' })
        : l.deliveryDate ? 'Para ' + fmtDate(l.deliveryDate) : '—';
      return `
        <div style="display:flex;align-items:center;gap:var(--space-3);padding:var(--space-2) var(--space-3);background:var(--color-bg);border-radius:var(--radius-sm)">
          <div style="flex:1">
            <span style="font-size:var(--text-sm);font-weight:500">${bolsas} bolsa${bolsas !== 1 ? 's' : ''}</span>
            <span style="font-size:var(--text-xs);color:var(--color-text-muted);margin-left:var(--space-2)">${l.grams}g</span>
            ${l.notes ? `<span style="font-size:var(--text-xs);color:var(--color-text-muted);margin-left:var(--space-2)">· ${l.notes}</span>` : ''}
          </div>
          <span style="font-size:var(--text-xs);color:var(--color-text-muted)">${fecha}</span>
          <button class="btn btn-xs btn-ghost" style="color:var(--color-text-muted)" onclick="ProductionModule.removeLog(${l.id})" title="Eliminar">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      `;
    }).join('');

    return `
      <div class="card">
        <div class="card-header">
          <div class="card-title">Historial de masa</div>
          <button class="btn btn-xs btn-ghost" style="color:var(--color-text-muted)" onclick="ProductionModule.clearAllMasa()">Limpiar todo</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:var(--space-2)">${rows}</div>
      </div>
    `;
  }

  // ─── Modal: registrar masa hecha ─────────────────────────────────────────────
  function openMasaModal() {
    App.openModal({
      title: 'Registrar masa hecha',
      body: `
        <div class="form-group">
          <label class="form-label">¿Cuántas bolsas de 1kg harina hiciste?</label>
          <input class="form-input" id="fMasaBolsas" type="number" min="0.5" step="0.5" value="1"
            style="font-size:var(--text-xl);text-align:center;height:52px" />
          <div class="form-hint">1 bolsa = ${HARINA_POR_BOLSA}g harina → ${MASA_POR_BOLSA}g masa</div>
        </div>
        <div class="form-group">
          <label class="form-label">Notas <span>opcional</span></label>
          <input class="form-input" id="fMasaNotes" type="text" placeholder="ej: masa de romero, lote especial…" />
        </div>
      `,
      primaryLabel: 'Registrar',
      onConfirm: () => {
        const bolsas = parseFloat(document.getElementById('fMasaBolsas').value) || 0;
        if (bolsas <= 0) { App.toast('error', 'Ingresá la cantidad de bolsas'); return false; }
        const notes = document.getElementById('fMasaNotes')?.value.trim() || '';
        Store.masaLog.create({
          bolsas,
          grams: Math.round(bolsas * MASA_POR_BOLSA),
          notes,
          createdAt: Date.now(),
        });
        App.toast('success', `${bolsas} bolsa${bolsas !== 1 ? 's' : ''} registrada${bolsas !== 1 ? 's' : ''} — stock actualizado`);
        render(document.getElementById('pageContent'));
        return true;
      },
    });
  }

  // ─── Acciones ─────────────────────────────────────────────────────────────────
  function removeLog(id) {
    if (!confirm('¿Eliminar este registro de masa?')) return;
    Store.masaLog.remove(id);
    render(document.getElementById('pageContent'));
  }

  function clearAllMasa() {
    if (!confirm('¿Limpiar todo el historial de masa? El stock vuelve a cero.')) return;
    Store.masaLog.all().forEach(l => Store.masaLog.remove(l.id));
    render(document.getElementById('pageContent'));
  }

  // ─── Modal: ajuste manual de stock ───────────────────────────────────────────
  function openAjusteModal() {
    const masaTotal     = getMasaTotal();
    const trackingStart = getTrackingStart();
    const masaConsumida = trackingStart
      ? masaDeOrders(Store.orders.where(o => o.status === 'entregado' && (o.deliveryDate || o.date || '') >= trackingStart))
      : 0;
    const masaEnStock = masaTotal - masaConsumida;
    const stockActualBolsas = masaEnStock > 0 ? (masaEnStock / MASA_POR_BOLSA).toFixed(1) : '0';

    App.openModal({
      title: 'Ajustar stock de masa',
      body: `
        <div class="form-group">
          <div style="background:var(--color-bg);border-radius:var(--radius-sm);padding:var(--space-3);margin-bottom:var(--space-3);font-size:var(--text-sm);color:var(--color-text-secondary)">
            Stock calculado actualmente: <strong>${stockActualBolsas} bolsas</strong>
          </div>
          <label class="form-label">¿Cuántas bolsas de harina tenés físicamente ahora?</label>
          <input class="form-input" id="fAjusteBolsas" type="number" min="0" step="0.5" value="${stockActualBolsas}"
            style="font-size:var(--text-xl);text-align:center;height:52px" />
          <div class="form-hint">1 bolsa = ${HARINA_POR_BOLSA}g harina → ${MASA_POR_BOLSA}g masa. Se agrega una corrección al historial.</div>
        </div>
      `,
      primaryLabel: 'Guardar',
      onConfirm: () => {
        const nuevasBolsas = parseFloat(document.getElementById('fAjusteBolsas').value);
        if (isNaN(nuevasBolsas) || nuevasBolsas < 0) { App.toast('error', 'Ingresá una cantidad válida'); return false; }
        const nuevoGrams  = Math.round(nuevasBolsas * MASA_POR_BOLSA);
        const corrGrams   = nuevoGrams - masaEnStock;
        if (corrGrams === 0) { App.toast('success', 'Sin cambios necesarios'); return true; }
        Store.masaLog.create({
          bolsas: corrGrams / MASA_POR_BOLSA,
          grams:  corrGrams,
          notes:  'Ajuste manual de stock',
          createdAt: Date.now(),
        });
        App.toast('success', 'Stock ajustado a ' + nuevasBolsas + ' bolsas');
        render(document.getElementById('pageContent'));
        return true;
      },
    });
  }

  function marcarEntregado(id) {
    Store.orders.update(id, { status: 'entregado' });
    App.toast('success', 'Pedido marcado como entregado');
    render(document.getElementById('pageContent'));
  }

  return { render, openMasaModal, openAjusteModal, removeLog, clearAllMasa, marcarEntregado, marcarProducto, openCreateModal: openMasaModal };
})();
