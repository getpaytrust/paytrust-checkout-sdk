const CSS = `
.paytrust-checkout{font-family:inherit;color:inherit;display:flex;flex-direction:column;gap:14px}
.paytrust-test-badge{margin:0;padding:8px 12px;border-radius:10px;background:#fff4e5;color:#a85500;font-size:13px}
.paytrust-methods{display:flex;gap:8px;flex-wrap:wrap}
.paytrust-method{font:inherit;font-size:14px;padding:10px 16px;border-radius:999px;border:1px solid #d2d2d7;background:#fff;color:#1d1d1f;cursor:pointer}
.paytrust-method[aria-checked="true"]{border-color:#ff9308;box-shadow:0 0 0 1px #ff9308}
.paytrust-method:disabled{opacity:.6;cursor:default}
.paytrust-hint{margin:0;font-size:14px;color:#6e6e73}
.paytrust-panel[hidden]{display:none}
.paytrust-pix{display:flex;flex-direction:column;gap:10px;align-items:flex-start}
.paytrust-pix img{border-radius:14px;background:#fff;padding:8px;border:1px solid #d2d2d7}
.paytrust-pix label{display:flex;flex-direction:column;gap:6px;width:100%;font-size:13px;color:#6e6e73}
.paytrust-pix textarea{font:12px/1.4 ui-monospace,Menlo,monospace;padding:10px;border-radius:10px;border:1px solid #d2d2d7;resize:none;width:100%}
.paytrust-copy{font:inherit;font-size:14px;padding:10px 16px;border-radius:999px;border:0;background:#ff9308;color:#1d1d1f;cursor:pointer}
.paytrust-checkout--busy{opacity:.85}
`;

export function injectStyles(doc) {
  if (doc.getElementById('paytrust-checkout-styles')) return;
  const style = doc.createElement('style');
  style.id = 'paytrust-checkout-styles';
  style.textContent = CSS;
  doc.head.append(style);
}
