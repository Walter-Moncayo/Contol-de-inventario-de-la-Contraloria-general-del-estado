import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ArrowDownToLine, Lock, Pencil, Search, X } from 'lucide-react';
import { apiRequest, formatCurrency } from '../lib/api';
import type { Entrada, Producto, Proveedor, UserRole } from '../types';

interface EntradasViewProps {
  userRole: UserRole;
  preselectedProductId?: number;
  onClearPreselect: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

function normalizeSearchText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function parseDecimal4(value: string): number {
  const raw = value.trim().replace(/\s+/g, '');
  if (!raw) return NaN;
  let normalized = raw;
  const hasComma = raw.includes(',');
  const hasDot = raw.includes('.');
  if (hasComma && hasDot) {
    normalized =
      raw.lastIndexOf(',') > raw.lastIndexOf('.')
        ? raw.replace(/\./g, '').replace(',', '.')
        : raw.replace(/,/g, '');
  } else if (hasComma) {
    normalized = raw.replace(',', '.');
  }
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return NaN;
  const n = Number(normalized);
  return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 10000) / 10000 : NaN;
}

function formatUnitCost4(value: number): string {
  if (!Number.isFinite(value)) return '$0,00';
  const hasExtraDecimals = Math.abs(value * 100 - Math.round(value * 100)) > 0.00005;
  const decimals = hasExtraDecimals ? 4 : 2;
  return `$${value.toFixed(decimals).replace('.', ',')}`;
}

function formatDecimalInput4(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const rounded = Math.round((value + Number.EPSILON) * 10000) / 10000;
  return String(rounded).replace('.', ',');
}

export function EntradasView({ userRole, preselectedProductId, onClearPreselect, onNotify }: EntradasViewProps) {
  const isAdmin = userRole === 'ADMIN';
  const [productos, setProductos] = useState<Producto[]>([]);
  const [proveedores, setProveedores] = useState<Proveedor[]>([]);
  const [entradas, setEntradas] = useState<Entrada[]>([]);
  const [loading, setLoading] = useState(true);

  const [productSearch, setProductSearch] = useState('');
  const [productoId, setProductoId] = useState('');
  const [proveedorId, setProveedorId] = useState('');
  const [cantidad, setCantidad] = useState('1');
  const [precioUnitario, setPrecioUnitario] = useState('');
  const [fechaEntrada, setFechaEntrada] = useState(getLocalTodayIso);
  const [observacion, setObservacion] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [editingEntry, setEditingEntry] = useState<Entrada | null>(null);
  const [editForm, setEditForm] = useState<{
    producto_id: string;
    proveedor_id: string;
    cantidad: string;
    precio_unitario: string;
    fecha_entrada: string;
    observacion: string;
  } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  const [search, setSearch] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');

  async function loadCatalogAndHistory() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('q', search.trim());
      if (desde) params.set('desde', desde);
      if (hasta) params.set('hasta', hasta);

      const [prods, provs, history] = await Promise.all([
        apiRequest<Producto[]>('/api/productos'),
        apiRequest<Proveedor[]>('/api/proveedores'),
        apiRequest<Entrada[]>(`/api/entradas?${params.toString()}`),
      ]);
      setProductos(prods);
      setProveedores(provs);
      setEntradas(history);

      if (preselectedProductId) {
        const target = prods.find((p) => p.id === preselectedProductId);
        if (target) {
          setProductSearch('');
          setProductoId(String(target.id));
          setProveedorId(String(target.proveedor_id));
          setPrecioUnitario(formatDecimalInput4(target.precio));
        }
        onClearPreselect();
      } else if (!productoId && prods.length > 0) {
        setProductoId(String(prods[0].id));
        setProveedorId(String(prods[0].proveedor_id));
        setPrecioUnitario(formatDecimalInput4(prods[0].precio));
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar entradas.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadCatalogAndHistory();
  }, [desde, hasta]);

  function handleSelectProduct(idStr: string) {
    setProductoId(idStr);
    const prod = productos.find((p) => String(p.id) === idStr);
    if (prod) {
      setProveedorId(String(prod.proveedor_id));
      setPrecioUnitario(formatDecimalInput4(prod.precio));
    }
  }

  const filteredProductos = useMemo(() => {
    const tokens = normalizeSearchText(productSearch).trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return productos;
    return productos.filter((p) => {
      const haystack = normalizeSearchText(
        `${p.codigo} ${p.nombre} ${p.categoria_nombre} ${p.descripcion || ''}`
      );
      return tokens.every((tk) => haystack.includes(tk));
    });
  }, [productos, productSearch]);

  useEffect(() => {
    if (productos.length === 0) return;
    if (filteredProductos.length === 0) {
      if (productoId) setProductoId('');
      return;
    }
    const stillVisible = filteredProductos.some((p) => String(p.id) === productoId);
    if (!stillVisible) {
      handleSelectProduct(String(filteredProductos[0].id));
    }
  }, [filteredProductos, productos]);

  const selectedProduct = productos.find((p) => String(p.id) === productoId);
  const parsedCantidad = Math.max(0, Number(cantidad) || 0);
  const parsedCostoUnitario = parseDecimal4(precioUnitario);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!productoId || !proveedorId) {
      onNotify('error', 'Selecciona un producto y un proveedor válidos.');
      return;
    }
    if (!Number.isFinite(parsedCostoUnitario) || parsedCostoUnitario < 0) {
      onNotify('error', 'Ingresa un costo unitario válido (puedes usar hasta 4 decimales, ej. 532,3404).');
      return;
    }

    setSubmitting(true);
    try {
      await apiRequest('/api/entradas', {
        method: 'POST',
        body: JSON.stringify({
          producto_id: Number(productoId),
          proveedor_id: Number(proveedorId),
          cantidad: Number(cantidad),
          precio_unitario: parsedCostoUnitario,
          fecha_entrada: fechaEntrada,
          observacion: observacion.trim(),
        }),
      });
      onNotify('success', 'Ingreso registrado, stock actualizado y reflejado en reportes mensuales.');
      setCantidad('1');
      setObservacion('');
      await loadCatalogAndHistory();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo registrar la entrada.');
    } finally {
      setSubmitting(false);
    }
  }

  function openEditModal(entry: Entrada) {
    setEditingEntry(entry);
    setEditForm({
      producto_id: String(entry.producto_id),
      proveedor_id: String(entry.proveedor_id),
      cantidad: String(entry.cantidad),
      precio_unitario: formatDecimalInput4(entry.precio_unitario),
      fecha_entrada: entry.fecha_entrada,
      observacion: entry.observacion || '',
    });
  }

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    if (!editingEntry || !editForm) return;
    const numPrecio = parseDecimal4(editForm.precio_unitario);
    if (!Number.isFinite(numPrecio) || numPrecio < 0) {
      onNotify('error', 'Ingresa un costo unitario válido (hasta 4 decimales, ej. 532,3404).');
      return;
    }
    setSavingEdit(true);
    try {
      await apiRequest(`/api/entradas/${editingEntry.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          producto_id: Number(editForm.producto_id),
          proveedor_id: Number(editForm.proveedor_id),
          cantidad: Number(editForm.cantidad),
          precio_unitario: numPrecio,
          fecha_entrada: editForm.fecha_entrada,
          observacion: editForm.observacion.trim(),
        }),
      });
      onNotify('success', 'Entrada modificada y reportes mensuales actualizados.');
      setEditingEntry(null);
      setEditForm(null);
      await loadCatalogAndHistory();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo modificar la entrada.');
    } finally {
      setSavingEdit(false);
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left: Registration Form (Admin Only) */}
      {isAdmin ? (
        <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-4 sm:p-6">
          <h2 className="text-base font-semibold text-slate-900">Registrar entrada de stock</h2>
          <p className="text-xs text-slate-500 mt-0.5 mb-5">
            El stock del producto se incrementará automáticamente al confirmar.
          </p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="block text-xs font-medium text-slate-700">
                Producto
              </label>
              <span className="text-[11px] font-mono text-slate-500">
                {filteredProductos.length} {filteredProductos.length === 1 ? 'ítem' : 'ítems'}
              </span>
            </div>

            <div className="relative mb-2">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={productSearch}
                onChange={(e) => setProductSearch(e.target.value)}
                placeholder="Buscar producto por código, nombre o categoría..."
                aria-label="Filtrar producto por código, nombre o categoría"
                className="w-full pl-8 pr-8 py-2 text-xs border border-slate-300 rounded-lg bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
              {productSearch && (
                <button
                  type="button"
                  onClick={() => setProductSearch('')}
                  aria-label="Limpiar filtro de producto"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {productSearch.trim() !== '' && filteredProductos.length > 0 && (
              <div className="mb-2 max-h-40 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100 bg-white">
                {filteredProductos.slice(0, 8).map((p) => {
                  const isSelected = String(p.id) === productoId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handleSelectProduct(String(p.id))}
                      className={`w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-blue-50 text-blue-950 font-semibold'
                          : 'hover:bg-slate-50 text-slate-700'
                      }`}
                    >
                      <span className="truncate">
                        <span className="font-mono text-slate-500 mr-1.5">{p.codigo}</span>
                        {p.nombre}
                      </span>
                      <span className="font-mono text-[11px] shrink-0 text-slate-500">
                        Stock: {p.stock_actual}
                      </span>
                    </button>
                  );
                })}
                {filteredProductos.length > 8 && (
                  <div className="px-3 py-1.5 text-[11px] text-slate-500 bg-slate-50">
                    Mostrando 8 de {filteredProductos.length} coincidencias — selecciona abajo o refina la búsqueda.
                  </div>
                )}
              </div>
            )}

            <select
              required
              value={productoId}
              onChange={(e) => handleSelectProduct(e.target.value)}
              aria-label="Producto"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
            >
              {filteredProductos.length === 0 ? (
                <option value="">Sin coincidencias para &quot;{productSearch.trim()}&quot;</option>
              ) : (
                <>
                  <option value="">Seleccionar producto</option>
                  {filteredProductos.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.codigo} — {p.nombre} (Stock: {p.stock_actual})
                    </option>
                  ))}
                </>
              )}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Proveedor</label>
            <select
              required
              value={proveedorId}
              onChange={(e) => setProveedorId(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
            >
              <option value="">Seleccionar proveedor</option>
              {proveedores.map((pr) => (
                <option key={pr.id} value={pr.id}>
                  {pr.razon_social}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Cantidad recibida</label>
              <input
                type="number"
                min="1"
                step="1"
                required
                value={cantidad}
                onChange={(e) => setCantidad(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Costo unitario <span className="text-[11px] font-normal text-slate-400">(hasta 4 dec.)</span>
              </label>
              <input
                type="text"
                inputMode="decimal"
                required
                value={precioUnitario}
                onChange={(e) => setPrecioUnitario(e.target.value)}
                placeholder="Ej. 532,3404"
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Fecha de ingreso</label>
            <input
              type="date"
              required
              value={fechaEntrada}
              onChange={(e) => setFechaEntrada(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Observación / Guía</label>
            <textarea
              rows={2}
              value={observacion}
              onChange={(e) => setObservacion(e.target.value)}
              placeholder="Ej. Factura F001-320, reposición mensual"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
            />
          </div>

          {selectedProduct && (
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 space-y-1">
              <div className="flex justify-between">
                <span>Stock actual:</span>
                <span className="font-mono font-semibold tabular-nums">{selectedProduct.stock_actual} unid.</span>
              </div>
              <div className="flex justify-between text-blue-800 font-semibold">
                <span>Nuevo stock proyectado:</span>
                <span className="font-mono tabular-nums">
                  {selectedProduct.stock_actual + parsedCantidad} unid.
                </span>
              </div>
              {Number.isFinite(parsedCostoUnitario) && parsedCostoUnitario >= 0 && parsedCantidad > 0 && (
                <div className="flex justify-between text-slate-600 pt-1 border-t border-slate-200">
                  <span>Valor total ingreso:</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatCurrency(Math.round(parsedCantidad * parsedCostoUnitario * 100) / 100)}
                  </span>
                </div>
              )}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 bg-slate-900 hover:bg-blue-900 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-60 cursor-pointer"
          >
            <ArrowDownToLine className="w-4 h-4" />
            <span>{submitting ? 'Registrando...' : 'Registrar entrada'}</span>
          </button>
        </form>
        </div>
      ) : (
        <div className="xl:col-span-4 bg-white border border-slate-200 rounded-xl p-4 sm:p-6">
          <div className="flex items-center gap-2.5 text-slate-900 font-semibold text-sm">
            <div className="p-2 bg-slate-100 rounded-lg text-slate-700">
              <Lock className="w-4 h-4" />
            </div>
            <span>Ingreso exclusivo del Administrador</span>
          </div>
          <p className="mt-3 text-xs text-slate-600 leading-relaxed">
            Por normativa de control interno, únicamente el usuario con rol <span className="font-semibold">Administrador</span> puede registrar ingresos de inventario y reposiciones de stock.
          </p>
          <p className="mt-2 text-xs text-slate-500">
            Como empleado puedes consultar el historial cronológico completo de ingresos en el panel derecho.
          </p>
        </div>
      )}

      {/* Right: Entries History */}
      <div className="xl:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Historial de entradas</h2>
            <p className="text-xs text-slate-500">Registro cronológico de ingresos al almacén</p>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadCatalogAndHistory();
            }}
            className="flex flex-wrap items-center gap-2 w-full lg:w-auto"
          >
            <div className="relative w-full sm:w-auto">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar producto o nota..."
                className="w-full sm:w-48 pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>
            <input
              type="date"
              value={desde}
              onChange={(e) => setDesde(e.target.value)}
              aria-label="Desde"
              className="flex-1 sm:flex-none min-w-[130px] px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
            />
            <input
              type="date"
              value={hasta}
              onChange={(e) => setHasta(e.target.value)}
              aria-label="Hasta"
              className="flex-1 sm:flex-none min-w-[130px] px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
            />
            <button
              type="submit"
              className="w-full sm:w-auto px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg cursor-pointer"
            >
              Filtrar
            </button>
          </form>
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-10 bg-slate-100 rounded animate-pulse" />
            ))}
          </div>
        ) : entradas.length === 0 ? (
          <div className="p-12 text-center text-sm text-slate-500">
            No se encontraron registros de entrada con los criterios aplicados.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Fecha</th>
                  <th className="py-3 px-4">Producto</th>
                  <th className="py-3 px-4">Proveedor</th>
                  <th className="py-3 px-4 text-right">Cantidad</th>
                  <th className="py-3 px-4 text-right">Costo Unit.</th>
                  <th className="py-3 px-4">Responsable</th>
                  {isAdmin && <th className="py-3 px-4 text-right">Acciones</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {entradas.map((entry) => (
                  <tr key={entry.id} className="hover:bg-slate-50">
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {entry.fecha_entrada}
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-medium text-slate-900 text-sm">{entry.producto_nombre}</p>
                      <p className="text-xs text-slate-500 font-mono">
                        {entry.producto_codigo}
                        {entry.observacion ? ` · ${entry.observacion}` : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">{entry.proveedor_nombre}</td>
                    <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-emerald-700 tabular-nums whitespace-nowrap">
                      +{entry.cantidad}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-slate-800 tabular-nums whitespace-nowrap">
                      {formatUnitCost4(entry.precio_unitario)}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">{entry.usuario_nombre}</td>
                    {isAdmin && (
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => openEditModal(entry)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-blue-900 bg-slate-100 hover:bg-blue-50 border border-slate-200 hover:border-blue-200 rounded-lg transition-colors cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                          <span>Editar</span>
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Edit Entrada Modal (Admin Only) */}
      {isAdmin && editingEntry && editForm && (() => {
        const editPrecioNum = parseDecimal4(editForm.precio_unitario);
        const editCantNum = Math.max(0, Number(editForm.cantidad) || 0);
        const targetProd = productos.find((p) => String(p.id) === editForm.producto_id);
        const sameProd = Number(editForm.producto_id) === editingEntry.producto_id;
        const deltaStock = editCantNum - editingEntry.cantidad;
        const projectedStock = targetProd
          ? sameProd
            ? targetProd.stock_actual + deltaStock
            : targetProd.stock_actual + editCantNum
          : null;

        return (
          <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
            <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-lg max-h-[92vh] overflow-y-auto shadow-xl">
              <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Modificar entrada #{editingEntry.id}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Actualiza fecha de ingreso, cantidad o costo unitario (hasta 4 decimales).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setEditingEntry(null);
                    setEditForm(null);
                  }}
                  aria-label="Cerrar"
                  className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <form onSubmit={handleSaveEdit} className="p-4 sm:p-6 space-y-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Producto</label>
                  <select
                    required
                    value={editForm.producto_id}
                    onChange={(e) => setEditForm({ ...editForm, producto_id: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                  >
                    {productos.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.codigo} — {p.nombre} (Stock: {p.stock_actual})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Proveedor</label>
                  <select
                    required
                    value={editForm.proveedor_id}
                    onChange={(e) => setEditForm({ ...editForm, proveedor_id: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                  >
                    {proveedores.map((pr) => (
                      <option key={pr.id} value={pr.id}>
                        {pr.razon_social}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Cantidad</label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      required
                      value={editForm.cantidad}
                      onChange={(e) => setEditForm({ ...editForm, cantidad: e.target.value })}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Costo unitario (4 dec.)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      required
                      value={editForm.precio_unitario}
                      onChange={(e) => setEditForm({ ...editForm, precio_unitario: e.target.value })}
                      placeholder="532,3404"
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Fecha de ingreso</label>
                    <input
                      type="date"
                      required
                      value={editForm.fecha_entrada}
                      onChange={(e) => setEditForm({ ...editForm, fecha_entrada: e.target.value })}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Observación / Guía</label>
                  <textarea
                    rows={2}
                    value={editForm.observacion}
                    onChange={(e) => setEditForm({ ...editForm, observacion: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>

                {targetProd && (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-700 space-y-1">
                    <div className="flex justify-between">
                      <span>Cantidad original:</span>
                      <span className="font-mono font-semibold">{editingEntry.cantidad} unid.</span>
                    </div>
                    <div className="flex justify-between text-blue-800 font-semibold">
                      <span>Stock resultante en {targetProd.codigo}:</span>
                      <span className="font-mono">{projectedStock} unid.</span>
                    </div>
                    {Number.isFinite(editPrecioNum) && editPrecioNum >= 0 && editCantNum > 0 && (
                      <div className="flex justify-between text-slate-600 pt-1 border-t border-slate-200">
                        <span>Valor total actualizado:</span>
                        <span className="font-mono font-semibold">
                          {formatCurrency(Math.round(editCantNum * editPrecioNum * 100) / 100)}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingEntry(null);
                      setEditForm(null);
                    }}
                    className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-blue-900 rounded-lg disabled:opacity-60 cursor-pointer"
                  >
                    {savingEdit ? 'Guardando...' : 'Guardar cambios'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
