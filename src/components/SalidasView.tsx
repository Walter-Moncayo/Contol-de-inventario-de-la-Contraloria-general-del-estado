import { useEffect, useState } from 'react';
import { FileText, Search } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { generateEgresoPdfFromSalidas } from '../lib/exportEgresoPdf';
import type { Salida } from '../types';

interface SalidasViewProps {
  currentUserName: string;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

export function SalidasView({ onNotify }: SalidasViewProps) {
  const [salidas, setSalidas] = useState<Salida[]>([]);
  const [loading, setLoading] = useState(true);

  const [search, setSearch] = useState('');
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');

  async function loadHistory() {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('q', search.trim());
      if (desde) params.set('desde', desde);
      if (hasta) params.set('hasta', hasta);

      const history = await apiRequest<Salida[]>(`/api/salidas?${params.toString()}`);
      setSalidas(history);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Error al cargar el historial de egresos.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadHistory();
  }, [desde, hasta]);

  function handleDownloadRowPdf(row: Salida) {
    if (row.numero_egreso) {
      const group = salidas.filter(
        (s) => s.numero_egreso === row.numero_egreso && s.fecha_salida === row.fecha_salida
      );
      generateEgresoPdfFromSalidas(group.length > 0 ? group : [row]);
    } else {
      generateEgresoPdfFromSalidas([row]);
    }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
      <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Historial de egresos</h2>
          <p className="text-xs text-slate-500">
            Consulta y seguimiento permanente de egresos registrados ({salidas.length} registro(s))
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadHistory();
          }}
          className="flex flex-wrap items-center gap-2 w-full lg:w-auto"
        >
          <div className="relative w-full sm:w-auto">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar N°, artículo o requirente..."
              className="w-full sm:w-56 pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-700"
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
      ) : salidas.length === 0 ? (
        <div className="p-12 text-center text-sm text-slate-500">
          No se encontraron egresos con los criterios aplicados.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <th className="py-3 px-4">Egreso / Fecha</th>
                <th className="py-3 px-4">Artículo</th>
                <th className="py-3 px-4">Requirente / Destino</th>
                <th className="py-3 px-4">Motivo / Observación</th>
                <th className="py-3 px-4">Responsable</th>
                <th className="py-3 px-4 text-right">Cant.</th>
                <th className="py-3 px-4 text-right">Comprobante</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-sm">
              {salidas.map((exit) => (
                <tr key={exit.id} className="hover:bg-slate-50">
                  <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                    <p className="font-semibold text-slate-900">
                      N° {exit.numero_egreso || String(exit.id).padStart(3, '0')}
                    </p>
                    <p className="text-slate-500">{exit.fecha_salida}</p>
                  </td>
                  <td className="py-3 px-4">
                    <p className="font-medium text-slate-900 text-sm">{exit.producto_nombre}</p>
                    <p className="text-xs text-slate-500 font-mono">{exit.producto_codigo}</p>
                  </td>
                  <td className="py-3 px-4">
                    <p className="text-xs font-medium text-slate-800">
                      {exit.requirente || exit.destino || exit.motivo}
                    </p>
                    {exit.solicitud_numero && (
                      <p className="text-xs text-slate-500 font-mono">Sol: {exit.solicitud_numero}</p>
                    )}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600 max-w-xs truncate">
                    {exit.observacion || exit.motivo || '—'}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                    {exit.entrega_nombre || exit.usuario_nombre || 'Sistema'}
                  </td>
                  <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-red-700 tabular-nums whitespace-nowrap">
                    -{exit.cantidad}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleDownloadRowPdf(exit)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-blue-900 hover:text-white rounded-md transition-colors cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>PDF</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
