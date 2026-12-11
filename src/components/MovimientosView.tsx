import { useEffect, useState, type FormEvent } from 'react';
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  ChevronLeft,
  ChevronRight,
  History,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { AjusteStock, MovimientoUnificado, Producto } from '../types';
import { EntradasView } from './EntradasView';
import { SalidasView } from './SalidasView';

export type MovimientosTab = 'historial' | 'entradas' | 'salidas' | 'ajustes';

interface MovimientosViewProps {
  currentUserName: string;
  activeTab: MovimientosTab;
  onTabChange: (tab: MovimientosTab) => void;
  preselectedProductId?: number;
  onClearPreselect: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export function MovimientosView({
  currentUserName,
  activeTab,
  onTabChange,
  preselectedProductId,
  onClearPreselect,
  onNotify,
}: MovimientosViewProps) {
  // Unified History state
  const [movimientos, setMovimientos] = useState<MovimientoUnificado[]>([]);
  const [loadingHist, setLoadingHist] = useState(true);
  const [tipoFilter, setTipoFilter] = useState<'TODOS' | 'ENTRADA' | 'SALIDA' | 'AJUSTE'>('TODOS');
  const [histQuery, setHistQuery] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [histPage, setHistPage] = useState(1);
  const pageSize = 15;

  // Ajustes state
  const [productos, setProductos] = useState<Producto[]>([]);
  const [ajustes, setAjustes] = useState<AjusteStock[]>([]);
  const [loadingAjustes, setLoadingAjustes] = useState(false);
  const [ajusteProdId, setAjusteProdId] = useState('');
  const [ajusteTipo, setAjusteTipo] = useState<'INCREMENTO' | 'DISMINUCION' | 'CONTEO'>('INCREMENTO');
  const [ajusteCantidad, setAjusteCantidad] = useState('1');
  const [ajusteFecha, setAjusteFecha] = useState(() => new Date().toISOString().slice(0, 10));
  const [ajusteMotivo, setAjusteMotivo] = useState('');
  const [savingAjuste, setSavingAjuste] = useState(false);

  async function loadHistory() {
    setLoadingHist(true);
    try {
      const params = new URLSearchParams();
      params.set('tipo', tipoFilter);
      if (histQuery.trim()) params.set('q', histQuery.trim());
      if (desde) params.set('desde', desde);
      if (hasta) params.set('hasta', hasta);
      const data = await apiRequest<MovimientoUnificado[]>(`/api/movimientos?${params.toString()}`);
      setMovimientos(data);
      setHistPage(1);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar historial de movimientos.');
    } finally {
      setLoadingHist(false);
    }
  }

  async function loadAjustes() {
    setLoadingAjustes(true);
    try {
      const [prods, list] = await Promise.all([
        apiRequest<Producto[]>('/api/productos'),
        apiRequest<AjusteStock[]>('/api/ajustes'),
      ]);
      setProductos(prods);
      setAjustes(list);
      if (!ajusteProdId && prods.length > 0) {
        setAjusteProdId(String(prods[0].id));
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar ajustes de existencias.');
    } finally {
      setLoadingAjustes(false);
    }
  }

  useEffect(() => {
    if (activeTab === 'historial') {
      loadHistory();
    } else if (activeTab === 'ajustes') {
      loadAjustes();
    }
  }, [activeTab, tipoFilter, desde, hasta]);

  const selectedAjusteProd = productos.find((p) => String(p.id) === ajusteProdId);
  const parsedAjusteQty = Math.max(0, Math.floor(Number(ajusteCantidad) || 0));
  const projectedStock = selectedAjusteProd
    ? ajusteTipo === 'INCREMENTO'
      ? selectedAjusteProd.stock_actual + parsedAjusteQty
      : ajusteTipo === 'DISMINUCION'
        ? selectedAjusteProd.stock_actual - parsedAjusteQty
        : parsedAjusteQty
    : 0;
  const ajusteStockInvalid = Boolean(
    selectedAjusteProd && ajusteTipo === 'DISMINUCION' && parsedAjusteQty > selectedAjusteProd.stock_actual
  );

  async function handleSubmitAjuste(e: FormEvent) {
    e.preventDefault();
    if (!ajusteProdId) {
      onNotify('error', 'Selecciona un producto.');
      return;
    }
    if (ajusteStockInvalid) {
      onNotify('error', 'La disminución no puede superar el stock actual.');
      return;
    }
    setSavingAjuste(true);
    try {
      await apiRequest('/api/ajustes', {
        method: 'POST',
        body: JSON.stringify({
          producto_id: Number(ajusteProdId),
          tipo: ajusteTipo,
          cantidad: parsedAjusteQty,
          fecha_ajuste: ajusteFecha,
          motivo: ajusteMotivo.trim(),
        }),
      });
      onNotify('success', 'Ajuste de existencias aplicado y registrado en el historial.');
      setAjusteMotivo('');
      setAjusteCantidad('1');
      await loadAjustes();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo aplicar el ajuste.');
    } finally {
      setSavingAjuste(false);
    }
  }

  const tabs: { id: MovimientosTab; label: string; icon: typeof History }[] = [
    { id: 'historial', label: 'Historial de movimientos', icon: History },
    { id: 'entradas', label: 'Entradas', icon: ArrowDownToLine },
    { id: 'salidas', label: 'Historial de egresos', icon: ArrowUpFromLine },
    { id: 'ajustes', label: 'Ajustes de existencias', icon: SlidersHorizontal },
  ];

  const totalHistPages = Math.max(1, Math.ceil(movimientos.length / pageSize));
  const safeHistPage = Math.min(histPage, totalHistPages);
  const histSlice = movimientos.slice((safeHistPage - 1) * pageSize, safeHistPage * pageSize);

  return (
    <div className="space-y-5">
      {/* Top Segmented Navigation */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-3 sm:p-4 shadow-xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="p-2 rounded-xl bg-[#0B1426] text-emerald-400 shrink-0">
            <ArrowLeftRight className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Control integral de bodega</h2>
            <p className="text-xs text-slate-500">Entradas, egresos oficiales, ajustes y trazabilidad por responsable</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-xl w-full lg:w-auto">
          {tabs.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onTabChange(item.id)}
                className={`flex-1 sm:flex-none justify-center inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#0B1426] text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${active ? 'text-emerald-400' : ''}`} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Tab Content */}
      {activeTab === 'entradas' && (
        <EntradasView
          userRole="ADMIN"
          preselectedProductId={preselectedProductId}
          onClearPreselect={onClearPreselect}
          onNotify={onNotify}
        />
      )}

      {activeTab === 'salidas' && <SalidasView currentUserName={currentUserName} onNotify={onNotify} />}

      {activeTab === 'ajustes' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Ajuste Form */}
          <div className="xl:col-span-4 bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-6 shadow-xs">
            <h3 className="text-base font-bold text-slate-900">Registrar ajuste de stock</h3>
            <p className="text-xs text-slate-500 mt-0.5 mb-5">
              Corrige diferencias de conteo físico, mermas o devoluciones internas.
            </p>

            <form onSubmit={handleSubmitAjuste} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Producto</label>
                <select
                  required
                  value={ajusteProdId}
                  onChange={(e) => setAjusteProdId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                >
                  <option value="">Seleccionar producto</option>
                  {productos.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.codigo} — {p.nombre} (Stock: {p.stock_actual})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Tipo de ajuste</label>
                  <select
                    value={ajusteTipo}
                    onChange={(e) => setAjusteTipo(e.target.value as 'INCREMENTO' | 'DISMINUCION' | 'CONTEO')}
                    className="w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                  >
                    <option value="INCREMENTO">Incremento (+)</option>
                    <option value="DISMINUCION">Disminución (-)</option>
                    <option value="CONTEO">Conteo físico exacto</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    {ajusteTipo === 'CONTEO' ? 'Nuevo stock exacto' : 'Cantidad'}
                  </label>
                  <input
                    type="number"
                    min={ajusteTipo === 'CONTEO' ? 0 : 1}
                    step={1}
                    required
                    value={ajusteCantidad}
                    onChange={(e) => setAjusteCantidad(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Fecha de ajuste</label>
                <input
                  type="date"
                  required
                  value={ajusteFecha}
                  onChange={(e) => setAjusteFecha(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Justificación / Motivo</label>
                <textarea
                  rows={2}
                  required
                  minLength={3}
                  value={ajusteMotivo}
                  onChange={(e) => setAjusteMotivo(e.target.value)}
                  placeholder="Ej. Conteo físico mensual de bodega"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              {selectedAjusteProd && (
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-1">
                  <div className="flex justify-between text-slate-600">
                    <span>Stock actual:</span>
                    <span className="font-mono font-semibold tabular-nums">{selectedAjusteProd.stock_actual} unid.</span>
                  </div>
                  <div
                    className={`flex justify-between font-bold ${
                      ajusteStockInvalid ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    <span>Stock resultante:</span>
                    <span className="font-mono tabular-nums">{projectedStock} unid.</span>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={savingAjuste || ajusteStockInvalid}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-[#0B1426] hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors disabled:opacity-50 cursor-pointer"
              >
                <SlidersHorizontal className="w-4 h-4" />
                <span>{savingAjuste ? 'Aplicando ajuste...' : 'Aplicar ajuste de inventario'}</span>
              </button>
            </form>
          </div>

          {/* Right: Ajustes History */}
          <div className="xl:col-span-8 bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-base font-bold text-slate-900">Historial de ajustes de existencias</h3>
              <p className="text-xs text-slate-500">Auditoría de correcciones y conteos físicos realizados</p>
            </div>

            {loadingAjustes ? (
              <div className="p-6 space-y-3">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="h-10 bg-slate-100 rounded-lg animate-pulse" />
                ))}
              </div>
            ) : ajustes.length === 0 ? (
              <div className="p-12 text-center text-sm text-slate-500">
                Aún no se han registrado ajustes manuales de existencias.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                      <th className="py-3 px-4">Fecha</th>
                      <th className="py-3 px-4">Producto</th>
                      <th className="py-3 px-4">Tipo</th>
                      <th className="py-3 px-4 text-right">Stock ant. → nuevo</th>
                      <th className="py-3 px-4">Motivo</th>
                      <th className="py-3 px-4">Responsable</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {ajustes.map((a) => (
                      <tr key={a.id} className="hover:bg-slate-50/80">
                        <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                          {a.fecha_ajuste}
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900 text-xs">{a.producto_nombre}</p>
                          <p className="text-[11px] text-slate-500 font-mono">{a.producto_codigo}</p>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <span className="inline-block px-2 py-0.5 rounded text-[11px] font-semibold bg-blue-50 text-blue-800 border border-blue-200">
                            {a.tipo}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          <span className="text-slate-500">{a.cantidad_anterior}</span> →{' '}
                          <strong className="text-slate-900">{a.cantidad_nueva}</strong>
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 max-w-xs truncate">{a.motivo}</td>
                        <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">{a.usuario_nombre}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {activeTab === 'historial' && (
        <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
          <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-slate-900">Historial unificado de movimientos</h3>
              <p className="text-xs text-slate-500">
                Identificación visual de entradas, salidas y ajustes con fecha, cantidad y responsable
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                loadHistory();
              }}
              className="flex flex-wrap items-center gap-2 w-full lg:w-auto"
            >
              <div className="relative w-full sm:w-auto">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={histQuery}
                  onChange={(e) => setHistQuery(e.target.value)}
                  placeholder="Buscar producto, folio o responsable..."
                  className="w-full sm:w-56 pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <select
                value={tipoFilter}
                onChange={(e) => setTipoFilter(e.target.value as 'TODOS' | 'ENTRADA' | 'SALIDA' | 'AJUSTE')}
                aria-label="Filtrar por tipo de movimiento"
                className="w-full sm:w-auto px-3 py-1.5 text-xs font-medium border border-slate-200 rounded-xl bg-white"
              >
                <option value="TODOS">Todos los tipos</option>
                <option value="ENTRADA">Entradas</option>
                <option value="SALIDA">Salidas</option>
                <option value="AJUSTE">Ajustes</option>
              </select>

              <input
                type="date"
                value={desde}
                onChange={(e) => setDesde(e.target.value)}
                aria-label="Desde"
                className="flex-1 sm:flex-none min-w-[130px] px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-xl"
              />
              <input
                type="date"
                value={hasta}
                onChange={(e) => setHasta(e.target.value)}
                aria-label="Hasta"
                className="flex-1 sm:flex-none min-w-[130px] px-2.5 py-1.5 text-xs font-mono border border-slate-200 rounded-xl"
              />
              <button
                type="submit"
                className="w-full sm:w-auto px-3 py-1.5 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl cursor-pointer"
              >
                Filtrar
              </button>
            </form>
          </div>

          {loadingHist ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="h-11 bg-slate-100 rounded-lg animate-pulse" />
              ))}
            </div>
          ) : movimientos.length === 0 ? (
            <div className="p-12 text-center text-sm text-slate-500">
              No se encontraron movimientos con los filtros seleccionados.
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500">
                      <th className="py-3.5 px-4">Folio</th>
                      <th className="py-3.5 px-4">Tipo</th>
                      <th className="py-3.5 px-4">Fecha</th>
                      <th className="py-3.5 px-4">Producto</th>
                      <th className="py-3.5 px-4 text-right">Cantidad</th>
                      <th className="py-3.5 px-4">Contraparte / Detalle</th>
                      <th className="py-3.5 px-4">Responsable</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {histSlice.map((m) => (
                      <tr key={m.folio} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {m.folio}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          {m.tipo === 'ENTRADA' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                              <ArrowDownToLine className="w-3 h-3" /> ENTRADA
                            </span>
                          ) : m.tipo === 'SALIDA' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-red-50 text-red-800 border border-red-200">
                              <ArrowUpFromLine className="w-3 h-3" /> SALIDA
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-blue-50 text-blue-800 border border-blue-200">
                              <SlidersHorizontal className="w-3 h-3" /> AJUSTE
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                          {m.fecha}
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900 text-xs">{m.producto_nombre}</p>
                          <p className="text-[11px] text-slate-500 font-mono">{m.producto_codigo}</p>
                        </td>
                        <td
                          className={`py-3 px-4 text-right font-mono text-xs font-bold tabular-nums whitespace-nowrap ${
                            m.tipo === 'ENTRADA'
                              ? 'text-emerald-700'
                              : m.tipo === 'SALIDA'
                                ? 'text-red-700'
                                : 'text-blue-700'
                          }`}
                        >
                          {m.tipo === 'ENTRADA' ? `+${m.cantidad}` : m.tipo === 'SALIDA' ? `-${m.cantidad}` : m.cantidad}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 max-w-xs">
                          <p className="font-medium text-slate-800 truncate">{m.contraparte || m.subtipo}</p>
                          {m.detalle && <p className="text-[11px] text-slate-500 truncate">{m.detalle}</p>}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">{m.responsable}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="px-4 py-3 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
                <span className="tabular-nums">
                  Total: <strong className="text-slate-900">{movimientos.length}</strong> movimientos
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={safeHistPage <= 1}
                    onClick={() => setHistPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-200 bg-white hover:bg-slate-100 rounded-lg disabled:opacity-40 cursor-pointer"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    <span>Anterior</span>
                  </button>
                  <span className="font-mono tabular-nums">
                    {safeHistPage} / {totalHistPages}
                  </span>
                  <button
                    type="button"
                    disabled={safeHistPage >= totalHistPages}
                    onClick={() => setHistPage((p) => Math.min(totalHistPages, p + 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-200 bg-white hover:bg-slate-100 rounded-lg disabled:opacity-40 cursor-pointer"
                  >
                    <span>Siguiente</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
