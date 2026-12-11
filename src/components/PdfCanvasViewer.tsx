import { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ZoomIn, ZoomOut, RotateCcw } from 'lucide-react';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

interface PdfCanvasViewerProps {
  pdfBytes: Uint8Array | null;
  emptyText?: string;
  heightClassName?: string;
}

export function PdfCanvasViewer({
  pdfBytes,
  emptyText = 'Generando vista previa del comprobante PDF...',
  heightClassName = 'h-[500px] sm:h-[560px]',
}: PdfCanvasViewerProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pagesHostRef = useRef<HTMLDivElement | null>(null);

  const [containerWidth, setContainerWidth] = useState<number>(0);
  const [zoomFactor, setZoomFactor] = useState<number>(1);
  const [pageCount, setPageCount] = useState<number>(0);
  const [renderError, setRenderError] = useState<string>('');
  const [isRendering, setIsRendering] = useState<boolean>(false);

  // Measure available container width so PDF fits cleanly without horizontal overflow
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const nextW = Math.max(240, el.clientWidth - 32);
      setContainerWidth((prev) => (Math.abs(prev - nextW) > 4 ? nextW : prev));
    };

    updateWidth();
    const observer = new ResizeObserver(() => updateWidth());
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const host = pagesHostRef.current;
    if (!host) return;

    if (!pdfBytes || pdfBytes.byteLength === 0) {
      host.replaceChildren();
      setPageCount(0);
      setRenderError('');
      return;
    }

    if (containerWidth <= 0) return;

    let cancelled = false;
    const renderTasks: Array<{ cancel: () => void }> = [];
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;
    let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;

    async function renderAllPages() {
      setIsRendering(true);
      setRenderError('');

      try {
        // Clone bytes so PDF.js worker never detaches caller's Uint8Array buffer
        loadingTask = pdfjsLib.getDocument({
          data: pdfBytes!.slice(),
          useSystemFonts: true,
        });
        pdfDoc = await loadingTask.promise;
        if (cancelled) return;

        const total = pdfDoc.numPages;
        setPageCount(total);

        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const nodes: HTMLElement[] = [];

        for (let pageNum = 1; pageNum <= total; pageNum++) {
          if (cancelled) return;
          const page = await pdfDoc.getPage(pageNum);
          if (cancelled) return;

          const baseViewport = page.getViewport({ scale: 1 });
          const fitScale = Math.min(1.65, Math.max(0.45, containerWidth / baseViewport.width));
          const finalScale = fitScale * zoomFactor;
          const viewport = page.getViewport({ scale: finalScale });

          const wrapper = document.createElement('div');
          wrapper.className =
            'bg-white shadow-md border border-slate-300 rounded-sm overflow-hidden mx-auto relative';
          wrapper.style.width = `${Math.floor(viewport.width)}px`;

          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width * dpr);
          canvas.height = Math.floor(viewport.height * dpr);
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;
          canvas.style.display = 'block';

          const task = page.render({
            canvas,
            viewport,
            transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
          });
          renderTasks.push(task);
          await task.promise;
          if (cancelled) return;

          wrapper.appendChild(canvas);

          if (total > 1) {
            const badge = document.createElement('div');
            badge.className =
              'px-2.5 py-1 bg-slate-50 border-t border-slate-200 text-[10px] font-mono text-slate-500 text-right';
            badge.textContent = `Página ${pageNum} de ${total}`;
            wrapper.appendChild(badge);
          }

          nodes.push(wrapper);
        }

        if (!cancelled && pagesHostRef.current) {
          pagesHostRef.current.replaceChildren(...nodes);
        }
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          // Ignore cancellations triggered by rapid user edits
          if (!msg.toLowerCase().includes('cancel')) {
            setRenderError('No se pudo renderizar la vista previa del PDF.');
          }
        }
      } finally {
        if (!cancelled) {
          setIsRendering(false);
        }
        try {
          await pdfDoc?.cleanup();
          await loadingTask?.destroy();
        } catch {
          // ignore cleanup errors
        }
      }
    }

    renderAllPages();

    return () => {
      cancelled = true;
      for (const task of renderTasks) {
        try {
          task.cancel();
        } catch {
          // ignore
        }
      }
      try {
        loadingTask?.destroy();
      } catch {
        // ignore
      }
    };
  }, [pdfBytes, containerWidth, zoomFactor]);

  return (
    <div className={`flex flex-col bg-slate-200/80 ${heightClassName}`}>
      {/* Viewer Controls Bar */}
      <div className="px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between gap-2 text-[11px] text-slate-600 shrink-0">
        <span className="font-mono">
          {pageCount > 0 ? `${pageCount} ${pageCount === 1 ? 'página' : 'páginas'}` : 'Preparando documento...'}
          {isRendering ? ' · Actualizando...' : ''}
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setZoomFactor((z) => Math.max(0.65, Number((z - 0.15).toFixed(2))))}
            title="Alejar"
            className="p-1 rounded hover:bg-slate-200 text-slate-700 cursor-pointer"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <span className="font-mono w-11 text-center text-slate-700">{Math.round(zoomFactor * 100)}%</span>
          <button
            type="button"
            onClick={() => setZoomFactor((z) => Math.min(1.8, Number((z + 0.15).toFixed(2))))}
            title="Acercar"
            className="p-1 rounded hover:bg-slate-200 text-slate-700 cursor-pointer"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          {zoomFactor !== 1 && (
            <button
              type="button"
              onClick={() => setZoomFactor(1)}
              title="Restablecer ajuste"
              className="p-1 rounded hover:bg-slate-200 text-slate-700 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable Canvas Host */}
      <div ref={scrollContainerRef} className="flex-1 overflow-auto p-3 sm:p-4">
        {!pdfBytes || pdfBytes.byteLength === 0 ? (
          <div className="w-full h-full flex items-center justify-center text-xs text-slate-500">{emptyText}</div>
        ) : renderError ? (
          <div className="w-full h-full flex items-center justify-center text-xs text-red-700">{renderError}</div>
        ) : (
          <div ref={pagesHostRef} className="space-y-3" />
        )}
      </div>
    </div>
  );
}
