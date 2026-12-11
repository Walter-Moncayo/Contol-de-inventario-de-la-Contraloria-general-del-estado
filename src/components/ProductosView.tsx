import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  Plus,
  Search,
  Pencil,
  Trash2,
  X,
  Package,
  Eye,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ImagePlus,
  ArrowDownToLine,
  ArrowUpFromLine,
  SlidersHorizontal,
} from 'lucide-react';
import { apiRequest, formatCurrency } from '../lib/api';
import type { Categoria, MovimientoUnificado, Producto, Proveedor, UserRole } from '../types';

interface ProductosViewProps {
  userRole: UserRole;
  initialQuery?: string;
  onClearInitialQuery?: () => void;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

interface ProductFormState {
  codigo: string;
  nombre: string;
  descripcion: string;
  precio_compra: string;
  precio: string;
  imagen_url: string;
  stock_actual: string;
  stock_minimo: string;
  categoria_id: string;
  proveedor_id: string;
}

function ProductThumb({ src, alt, size = 'sm' }: { src?: string; alt: string; size?: 'sm' | 'lg' }) {
  const [broken, setBroken] = useState(false);

  useEffect(() => {
    setBroken(false);
  }, [src]);

  const dims = size === 'lg' ? 'w-20 h-20 rounded-xl' : 'w-10 h-10 rounded-lg';

  if (!src || broken) {
    return (
      <div
        className={`${dims} bg-slate-100 border border-slate-200/80 flex items-center justify-center shrink-0 text-slate-400`}
      >
        <Package className={size === 'lg' ? 'w-8 h-8' : 'w-4 h-4'} />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className={`${dims} object-cover border border-slate-200 bg-white shrink-0`}
    />
  );
}

export function ProductosView({ userRole, initialQuery, onClearInitialQuery, onNotify }: ProductosViewProps) {
  const isAdmin = userRole === 'ADMIN';
  const [productos, setProductos] = useState<Producto[]>([]);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [proveedores, setProveedores] = useState<Proveedor[]>([]);
  const [loading, setLoading] = useState(true);

  const [query, setQuery] = useState(initialQuery || '');
  const [categoriaFilter, setCategoriaFilter] = useState('');
  const [proveedorFilter, setProveedorFilter] = useState('');
  const [estadoFilter, setEstadoFilter] = useState('');

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Producto | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<Producto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [viewTarget, setViewTarget] = useState<Producto | null>(null);
  const [viewMovements, setViewMovements] = useState<MovimientoUnificado[]>([]);
  const [loadingViewMovs, setLoadingViewMovs] = useState(false);

  const [form, setForm] = useState<ProductFormState>({
    codigo: '',
    nombre: '',
    descripcion: '',
    precio_compra: '',
    precio: '',
    imagen_url: '',
    stock_actual: '0',
    stock_minimo: '5',
    categoria_id: '',
    proveedor_id: '',
  });

  async function fetchAll(overrideQuery?: string) {
    setLoading(true);
    try {
      const effectiveQuery = overrideQuery !== undefined ? overrideQuery : query;
      const params = new URLSearchParams();
      if (effectiveQuery.trim()) params.set('q', effectiveQuery.trim());
      if (categoriaFilter) params.set('categoriaId', categoriaFilter);
      if (proveedorFilter) params.set('proveedorId', proveedorFilter);
      if (estadoFilter) params.set('estado', estadoFilter);

      if (isAdmin) {
        const [prods, cats, provs] = await Promise.all([
          apiRequest<Producto[]>(`/api/productos?${params.toString()}`),
          apiRequest<Categoria[]>('/api/categorias'),
          apiRequest<Proveedor[]>('/api/proveedores'),
        ]);
        setProductos(prods);
        setCategorias(cats);
        setProveedores(provs);
      } else if (userRole === 'EMPLEADO') {
        const [prods, cats] = await Promise.all([
          apiRequest<Producto[]>(`/api/productos?${params.toString()}`),
          apiRequest<Categoria[]>('/api/categorias'),
        ]);
        setProductos(prods);
        setCategorias(cats);
        setProveedores([]);
      } else {
        const prods = await apiRequest<Producto[]>(`/api/productos?${params.toString()}`);
        setProductos(prods);
        setCategorias((prev) => {
          const map = new Map<number, Categoria>();
          for (const c of prev) map.set(c.id, c);
          for (const p of prods) {
            if (!map.has(p.categoria_id)) {
              map.set(p.categoria_id, {
                id: p.categoria_id,
                nombre: p.categoria_nombre,
                descripcion: '',
                creado_en: '',
              });
            }
          }
          return Array.from(map.values()).sort((a, b) => a.nombre.localeCompare(b.nombre));
        });
      }
      setPage(1);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar productos.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (initialQuery && initialQuery.trim()) {
      setQuery(initialQuery);
      fetchAll(initialQuery);
      onClearInitialQuery?.();
    }
  }, [initialQuery]);

  useEffect(() => {
    fetchAll();
  }, [categoriaFilter, proveedorFilter, estadoFilter]);

  function openCreateModal() {
    setEditing(null);
    setFormError('');
    setForm({
      codigo: '',
      nombre: '',
      descripcion: '',
      precio_compra: '',
      precio: '',
      imagen_url: '',
      stock_actual: '0',
      stock_minimo: '5',
      categoria_id: categorias[0] ? String(categorias[0].id) : '',
      proveedor_id: proveedores[0] ? String(proveedores[0].id) : '',
    });
    setModalOpen(true);
  }

  function openEditModal(prod: Producto) {
    setEditing(prod);
    setFormError('');
    setForm({
      codigo: prod.codigo,
      nombre: prod.nombre,
      descripcion: prod.descripcion,
      precio_compra: String(prod.precio_compra ?? prod.precio),
      precio: String(prod.precio),
      imagen_url: prod.imagen_url || '',
      stock_actual: String(prod.stock_actual),
      stock_minimo: String(prod.stock_minimo),
      categoria_id: String(prod.categoria_id),
      proveedor_id: String(prod.proveedor_id),
    });
    setModalOpen(true);
  }

  async function openViewModal(prod: Producto) {
    setViewTarget(prod);
    setViewMovements([]);
    if (isAdmin) {
      setLoadingViewMovs(true);
      try {
        const movs = await apiRequest<MovimientoUnificado[]>(`/api/productos/${prod.id}/movimientos`);
        setViewMovements(movs);
      } catch {
        setViewMovements([]);
      } finally {
        setLoadingViewMovs(false);
      }
    }
  }

  function handleImageUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setFormError('Solo se permiten imágenes PNG, JPG o WEBP.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const maxSide = 480;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/webp', 0.84);
        if (dataUrl.length > 900_000) {
          setFormError('La imagen es demasiado pesada incluso tras optimizarla.');
          return;
        }
        setForm((prev) => ({ ...prev, imagen_url: dataUrl }));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFormError('');
    setSaving(true);
    try {
      const parseDec4 = (s: string) => {
        const clean = s.trim().replace(',', '.');
        const n = Number(clean);
        return Number.isFinite(n) ? Math.round((n + Number.EPSILON) * 10000) / 10000 : NaN;
      };
      const precioVenta = parseDec4(form.precio);
      const precioCompra =
        form.precio_compra.trim() !== '' ? parseDec4(form.precio_compra) : precioVenta;

      const payload = {
        codigo: form.codigo.trim(),
        nombre: form.nombre.trim(),
        descripcion: form.descripcion.trim(),
        precio: precioVenta,
        precio_compra: precioCompra,
        imagen_url: form.imagen_url.trim(),
        stock_actual: Number(form.stock_actual),
        stock_minimo: Number(form.stock_minimo),
        categoria_id: Number(form.categoria_id),
        proveedor_id: Number(form.proveedor_id),
      };

      if (editing) {
        await apiRequest(`/api/productos/${editing.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        onNotify(
          'success',
          'Producto actualizado y sincronizado automáticamente en el sistema y en todos los reportes mensuales.'
        );
      } else {
        await apiRequest('/api/productos', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        onNotify('success', 'Producto registrado en el inventario.');
      }
      setModalOpen(false);
      await fetchAll();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'No se pudo guardar el producto.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await apiRequest(`/api/productos/${deleteTarget.id}`, { method: 'DELETE' });
      onNotify('success', `Producto "${deleteTarget.nombre}" eliminado.`);
      setDeleteTarget(null);
      await fetchAll();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'No se pudo eliminar el producto.');
      setDeleteTarget(null);
    } finally {
      setDeleting(false);
    }
  }

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    fetchAll();
  }

  function resetFilters() {
    setQuery('');
    setCategoriaFilter('');
    setProveedorFilter('');
    setEstadoFilter('');
    fetchAll('');
  }

  const hasFilters = Boolean(query.trim() || categoriaFilter || proveedorFilter || estadoFilter);
  const totalPages = Math.max(1, Math.ceil(productos.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * pageSize;
  const paginated = productos.slice(startIdx, startIdx + pageSize);

  return (
    <div className="space-y-5">
      {/* Advanced Filters & Actions Toolbar */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-4 sm:p-5 shadow-xs space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <form onSubmit={handleSearchSubmit} className="flex flex-1 flex-wrap items-center gap-2.5">
            <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Buscar por código, SKU, nombre o descripción..."
                className="w-full pl-9 pr-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
              />
            </div>

            <select
              value={categoriaFilter}
              onChange={(e) => setCategoriaFilter(e.target.value)}
              aria-label="Filtrar por categoría"
              className="w-full sm:w-auto px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-700"
            >
              <option value="">Todas las categorías</option>
              {categorias.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nombre}
                </option>
              ))}
            </select>

            {isAdmin && (
              <select
                value={proveedorFilter}
                onChange={(e) => setProveedorFilter(e.target.value)}
                aria-label="Filtrar por proveedor"
                className="w-full sm:w-auto px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-700"
              >
                <option value="">Todos los proveedores</option>
                {proveedores.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.razon_social}
                  </option>
                ))}
              </select>
            )}

            <select
              value={estadoFilter}
              onChange={(e) => setEstadoFilter(e.target.value)}
              aria-label="Filtrar por estado"
              className="w-full sm:w-auto px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-700"
            >
              <option value="">Todos los estados</option>
              <option value="DISPONIBLE">Disponible</option>
              <option value="STOCK_BAJO">Stock bajo</option>
              <option value="AGOTADO">Agotado</option>
            </select>

            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl transition-colors cursor-pointer whitespace-nowrap"
            >
              Buscar
            </button>

            {hasFilters && (
              <button
                type="button"
                onClick={resetFilters}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-xl cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Limpiar</span>
              </button>
            )}
          </form>

          {isAdmin && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-[#0B1426] hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors whitespace-nowrap cursor-pointer shadow-xs"
            >
              <Plus className="w-4 h-4" />
              <span>Nuevo producto</span>
            </button>
          )}
        </div>
      </div>

      {/* Products Table */}
      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
        {loading ? (
          <div className="p-8 space-y-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : productos.length === 0 ? (
          <div className="p-14 text-center">
            <Package className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="mt-3 text-sm font-semibold text-slate-800">No se encontraron productos</p>
            <p className="mt-1 text-xs text-slate-500">
              Ajusta los filtros de búsqueda o registra un nuevo artículo en el catálogo.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-[11px] font-semibold text-slate-500 tracking-wide">
                    <th className="py-3.5 px-4">Producto</th>
                    <th className="py-3.5 px-4">Código / SKU</th>
                    <th className="py-3.5 px-4">Categoría</th>
                    <th className="py-3.5 px-4 text-right">P. Compra</th>
                    <th className="py-3.5 px-4 text-right">P. Unitario</th>
                    <th className="py-3.5 px-4 text-right">Stock disp.</th>
                    <th className="py-3.5 px-4">Estado</th>
                    <th className="py-3.5 px-4 text-right">Acciones</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {paginated.map((prod) => {
                    const isOut = prod.stock_actual === 0;
                    const isLow = prod.stock_actual > 0 && prod.stock_actual <= prod.stock_minimo;
                    const compra = prod.precio_compra ?? prod.precio;

                    return (
                      <tr key={prod.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-3 min-w-[210px]">
                            <ProductThumb src={prod.imagen_url} alt={prod.nombre} />
                            <div className="min-w-0">
                              <p className="font-semibold text-slate-900 text-sm truncate max-w-[260px]">
                                {prod.nombre}
                              </p>
                              <p className="text-xs text-slate-500 truncate max-w-[260px]">
                                {prod.descripcion || prod.proveedor_nombre}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                          {prod.codigo}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                          {prod.categoria_nombre}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {formatCurrency(compra)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatCurrency(prod.precio)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          <span className="font-bold text-slate-900">{prod.stock_actual}</span>
                          <span className="text-slate-400"> / mín. {prod.stock_minimo}</span>
                        </td>
                        <td className="py-3 px-4 text-xs font-semibold whitespace-nowrap">
                          {isOut ? (
                            <span className="inline-flex items-center gap-1.5 text-red-700">
                              <XCircle className="w-3.5 h-3.5" />
                              <span>Agotado</span>
                            </span>
                          ) : isLow ? (
                            <span className="inline-flex items-center gap-1.5 text-amber-700">
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>Stock bajo</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-emerald-700">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Disponible</span>
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => openViewModal(prod)}
                              title="Visualizar detalles"
                              className="p-1.5 text-slate-500 hover:text-emerald-700 hover:bg-emerald-50 rounded-lg transition-colors cursor-pointer"
                            >
                              <Eye className="w-4 h-4" />
                            </button>
                            {isAdmin && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openEditModal(prod)}
                                  title="Editar producto"
                                  className="p-1.5 text-slate-500 hover:text-blue-800 hover:bg-blue-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <Pencil className="w-4 h-4" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setDeleteTarget(prod)}
                                  title="Eliminar producto"
                                  className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Bar */}
            <div className="px-4 py-3.5 border-t border-slate-200 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
              <div className="flex items-center gap-3">
                <span className="tabular-nums">
                  Mostrando <strong className="text-slate-900">{startIdx + 1}</strong>–
                  <strong className="text-slate-900">{Math.min(startIdx + pageSize, productos.length)}</strong> de{' '}
                  <strong className="text-slate-900">{productos.length}</strong> productos
                </span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  aria-label="Filas por página"
                  className="px-2 py-1 border border-slate-200 rounded-lg bg-white text-xs"
                >
                  <option value={10}>10 / pág.</option>
                  <option value={25}>25 / pág.</option>
                  <option value={50}>50 / pág.</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 bg-white hover:bg-slate-100 rounded-lg disabled:opacity-40 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Anterior</span>
                </button>
                <span className="font-mono text-xs px-2 tabular-nums">
                  {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-200 bg-white hover:bg-slate-100 rounded-lg disabled:opacity-40 cursor-pointer"
                >
                  <span>Siguiente</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* View Product Detail Modal */}
      {viewTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl max-h-[92vh] overflow-y-auto shadow-xl">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-3 min-w-0">
                <ProductThumb src={viewTarget.imagen_url} alt={viewTarget.nombre} size="lg" />
                <div className="min-w-0">
                  <p className="text-xs font-mono text-slate-500">{viewTarget.codigo}</p>
                  <h3 className="text-base font-bold text-slate-900 truncate">{viewTarget.nombre}</h3>
                  <p className="text-xs text-slate-500 truncate">
                    {viewTarget.categoria_nombre} · {viewTarget.proveedor_nombre}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setViewTarget(null)}
                className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 sm:p-6 space-y-5">
              {viewTarget.descripcion && (
                <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-xl text-xs text-slate-700">
                  <span className="font-semibold text-slate-900 block mb-0.5">Descripción / Unidad de medida</span>
                  {viewTarget.descripcion}
                </div>
              )}

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 border border-slate-200 rounded-xl">
                  <p className="text-[11px] text-slate-500">Precio compra</p>
                  <p className="text-sm font-bold font-mono text-slate-900 mt-1 tabular-nums">
                    {formatCurrency(viewTarget.precio_compra ?? viewTarget.precio)}
                  </p>
                </div>
                <div className="p-3.5 border border-slate-200 rounded-xl">
                  <p className="text-[11px] text-slate-500">Precio unitario</p>
                  <p className="text-sm font-bold font-mono text-slate-900 mt-1 tabular-nums">
                    {formatCurrency(viewTarget.precio)}
                  </p>
                </div>
                <div className="p-3.5 border border-slate-200 rounded-xl">
                  <p className="text-[11px] text-slate-500">Existencias</p>
                  <p className="text-sm font-bold font-mono text-slate-900 mt-1 tabular-nums">
                    {viewTarget.stock_actual}{' '}
                    <span className="text-xs font-normal text-slate-400">/ mín. {viewTarget.stock_minimo}</span>
                  </p>
                </div>
                <div className="p-3.5 border border-slate-200 rounded-xl">
                  <p className="text-[11px] text-slate-500">Valor en bodega</p>
                  <p className="text-sm font-bold font-mono text-emerald-700 mt-1 tabular-nums">
                    {formatCurrency(viewTarget.precio * viewTarget.stock_actual)}
                  </p>
                </div>
              </div>

              {isAdmin && (
                <div>
                  <h4 className="text-xs font-bold text-slate-800 mb-2">Últimos movimientos registrados</h4>
                  {loadingViewMovs ? (
                    <div className="h-20 bg-slate-100 rounded-xl animate-pulse" />
                  ) : viewMovements.length === 0 ? (
                    <p className="text-xs text-slate-500 py-4 text-center border border-slate-200 rounded-xl">
                      Sin movimientos recientes registrados para este artículo.
                    </p>
                  ) : (
                    <div className="border border-slate-200 rounded-xl overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-500">
                            <th className="py-2 px-3">Tipo</th>
                            <th className="py-2 px-3">Fecha</th>
                            <th className="py-2 px-3">Contraparte / Motivo</th>
                            <th className="py-2 px-3 text-right">Cant.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {viewMovements.slice(0, 8).map((m) => (
                            <tr key={m.folio}>
                              <td className="py-2 px-3 font-semibold whitespace-nowrap">
                                {m.tipo === 'ENTRADA' ? (
                                  <span className="inline-flex items-center gap-1 text-emerald-700">
                                    <ArrowDownToLine className="w-3 h-3" /> Entrada
                                  </span>
                                ) : m.tipo === 'SALIDA' ? (
                                  <span className="inline-flex items-center gap-1 text-red-700">
                                    <ArrowUpFromLine className="w-3 h-3" /> Salida
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 text-blue-700">
                                    <SlidersHorizontal className="w-3 h-3" /> Ajuste
                                  </span>
                                )}
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-600 tabular-nums">{m.fecha}</td>
                              <td className="py-2 px-3 text-slate-700 truncate max-w-[240px]">
                                {m.contraparte || m.detalle}
                              </td>
                              <td className="py-2 px-3 text-right font-mono font-semibold tabular-nums">
                                {m.tipo === 'ENTRADA' ? `+${m.cantidad}` : m.tipo === 'SALIDA' ? `-${m.cantidad}` : m.cantidad}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Product Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-xl max-h-[92vh] overflow-y-auto shadow-xl">
            <div className="px-4 sm:px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editing ? 'Editar producto' : 'Registrar nuevo producto'}
              </h3>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-4 sm:p-6 space-y-4">
              {formError && (
                <div className="px-4 py-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700">
                  {formError}
                </div>
              )}

              {/* Image URL / Upload Preview */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-3.5 bg-slate-50 border border-slate-200 rounded-xl">
                <ProductThumb src={form.imagen_url} alt={form.nombre || 'Vista previa'} size="lg" />
                <div className="flex-1 min-w-0 space-y-2">
                  <label className="block text-xs font-semibold text-slate-700">
                    Imagen del producto (URL o subir archivo)
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={form.imagen_url}
                      onChange={(e) => setForm({ ...form, imagen_url: e.target.value })}
                      placeholder="https://... o sube una imagen local"
                      className="flex-1 min-w-[160px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
                    />
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-100 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 cursor-pointer">
                      <ImagePlus className="w-3.5 h-3.5" />
                      <span>Subir</span>
                      <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleImageUpload} className="hidden" />
                    </label>
                    {form.imagen_url && (
                      <button
                        type="button"
                        onClick={() => setForm({ ...form, imagen_url: '' })}
                        className="text-xs text-red-700 hover:underline cursor-pointer"
                      >
                        Quitar
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Código / SKU</label>
                  <input
                    type="text"
                    required
                    value={form.codigo}
                    onChange={(e) => setForm({ ...form, codigo: e.target.value })}
                    placeholder="7751000010012"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Nombre del producto</label>
                  <input
                    type="text"
                    required
                    value={form.nombre}
                    onChange={(e) => setForm({ ...form, nombre: e.target.value })}
                    placeholder="Resma de papel bond A4"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Descripción y medida</label>
                <textarea
                  rows={2}
                  value={form.descripcion}
                  onChange={(e) => setForm({ ...form, descripcion: e.target.value })}
                  placeholder="Ej. Medida: RESMA · Especificaciones técnicas"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Precio compra</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={form.precio_compra}
                    onChange={(e) => setForm({ ...form, precio_compra: e.target.value })}
                    placeholder="0,0000"
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Precio unitario</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={form.precio}
                    onChange={(e) => setForm({ ...form, precio: e.target.value })}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Stock actual</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={form.stock_actual}
                    onChange={(e) => setForm({ ...form, stock_actual: e.target.value })}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Stock mínimo</label>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    required
                    value={form.stock_minimo}
                    onChange={(e) => setForm({ ...form, stock_minimo: e.target.value })}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Categoría</label>
                  <select
                    required
                    value={form.categoria_id}
                    onChange={(e) => setForm({ ...form, categoria_id: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                  >
                    <option value="">Seleccionar categoría</option>
                    {categorias.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.nombre}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Proveedor</label>
                  <select
                    required
                    value={form.proveedor_id}
                    onChange={(e) => setForm({ ...form, proveedor_id: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-xl bg-white focus:outline-none focus:ring-2 focus:ring-blue-700"
                  >
                    <option value="">Seleccionar proveedor</option>
                    {proveedores.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.razon_social}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="pt-4 border-t border-slate-200 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-semibold text-white bg-[#0B1426] hover:bg-emerald-700 rounded-xl disabled:opacity-60 cursor-pointer"
                >
                  {saving ? 'Guardando...' : editing ? 'Actualizar producto' : 'Registrar producto'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-3 sm:p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-5 sm:p-6 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">Eliminar producto</h3>
            <p className="mt-2 text-sm text-slate-600">
              ¿Confirmas eliminar <span className="font-semibold text-slate-900">{deleteTarget.nombre}</span>? Solo es
              posible si no tiene historial de entradas, salidas o ajustes.
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-xl disabled:opacity-60 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDelete}
                className="px-4 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 rounded-xl disabled:opacity-60 cursor-pointer"
              >
                {deleting ? 'Eliminando...' : 'Eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
