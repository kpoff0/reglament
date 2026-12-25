import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { flowKinds } from './process-editor.jsx';

export function ProcessNodePreview({ ref, viewport, onStart }) {
  const [preview, setPreview] = useState(null);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef(null);
  const current = useRef(null);
  const pending = useRef(null);
  function close() {
    clearTimeout(timer.current);
    current.current = null;
    pending.current = null;
    setLeaving(false);
    setPreview(null);
  }
  function hold() {
    clearTimeout(timer.current);
    setLeaving(false);
  }
  function dismiss() {
    clearTimeout(timer.current);
    pending.current = null;
    if (current.current == null) return;
    timer.current = setTimeout(() => {
      setLeaving(true);
      timer.current = setTimeout(close, 150);
    }, 120);
  }
  useImperativeHandle(ref, () => ({
    show(node, anchor) {
      if (current.current === node.id) { hold(); return; }
      if (pending.current === node.id) return;
      onStart();
      clearTimeout(timer.current);
      if (current.current != null) close();
      pending.current = node.id;
      timer.current = setTimeout(() => {
        pending.current = null;
        const bounds = viewport.current?.getBoundingClientRect();
        if (!bounds || !anchor.isConnected) return;
        const item = anchor.getBoundingClientRect();
        const width = Math.min(300, bounds.width - 22);
        const anchorX = item.left + item.width / 2 - bounds.left;
        const x = Math.max(10, Math.min(anchorX - width / 2, bounds.width - width - 10));
        const below = bounds.bottom - item.bottom;
        const above = item.top - bounds.top;
        const flip = below < 160 && above > below;
        const y = flip ? bounds.bottom - item.top + 10 : item.bottom - bounds.top + 10;
        const maxHeight = Math.max(32, Math.min(300, (flip ? above : below) - 16));
        current.current = node.id;
        setPreview({ node, x, y, width, maxHeight, flip, arrow: Math.max(12, Math.min(width - 12, anchorX - x)) });
      }, 300);
    },
    dismiss,
    close,
  }));
  useEffect(() => {
    const observer = new MutationObserver(close);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => { observer.disconnect(); clearTimeout(timer.current); };
  }, []);
  if (!preview || !viewport.current) return null;
  const { node, x, y, width, maxHeight, flip, arrow } = preview;
  return createPortal(<aside className={`process-node-preview ${leaving ? 'process-preview-leaving' : ''} ${flip ? 'process-preview-above' : ''}`} aria-label="Краткая информация об операции"
    style={{ left: x, width, '--diagram-preview-arrow': `${arrow}px`, [flip ? 'bottom' : 'top']: y }}
    onPointerEnter={hold} onPointerLeave={dismiss}>
    <div className="process-preview-scroll" style={{ maxHeight }}>
    <strong>{node.label}</strong>
    <p>{flowKinds[node.kind] || 'Операция'}{node.actor && ` · ${node.actor}`}</p>
    {node.excerpt && <blockquote>{node.excerpt}</blockquote>}
    {node.changes.some((change) => change.kind === 'bottleneck') && <span className="pill amber">Узкое место</span>}
    </div>
  </aside>, viewport.current);
}
