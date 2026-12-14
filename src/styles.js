const CSS = `
.paytrust-checkout{--pt-text:#1d1d1f;--pt-label:#6e6e73;--pt-placeholder:#a1a1a6;--pt-bg:#fff;--pt-border:#d2d2d7;--pt-radius:10px;--pt-error:#d70015;--pt-focus:#ff9308;--pt-font-size:16px;font-family:inherit;color:var(--pt-text);display:flex;flex-direction:column;gap:14px}
.paytrust-checkout *{box-sizing:border-box}
.paytrust-test-badge{margin:0;padding:8px 12px;border-radius:10px;background:#fff4e5;color:#a85500;font-size:13px}
.paytrust-methods{display:flex;gap:8px;flex-wrap:wrap}
.paytrust-method{font:inherit;font-size:14px;padding:10px 16px;border-radius:999px;border:1px solid var(--pt-border);background:var(--pt-bg);color:var(--pt-text);cursor:pointer}
.paytrust-method[aria-checked="true"]{border-color:var(--pt-focus);box-shadow:0 0 0 1px var(--pt-focus)}
.paytrust-method:disabled{opacity:.6;cursor:default}
.paytrust-panel[hidden]{display:none}
.paytrust-hint{margin:0;font-size:14px;color:var(--pt-label)}
.paytrust-processor{margin-top:10px;font-size:12px}
.paytrust-fields{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}
.paytrust-field{position:relative;display:flex;flex-direction:column;gap:6px;min-width:0}
.paytrust-field--number,.paytrust-field--holder{grid-column:1/-1}
.paytrust-field label{font-size:13px;color:var(--pt-label)}
.paytrust-field input,.paytrust-hosted{font:inherit;font-size:var(--pt-font-size);color:var(--pt-text);background:var(--pt-bg);border:1px solid var(--pt-border);border-radius:var(--pt-radius);padding:12px 14px;width:100%;min-width:0;outline:none}
.paytrust-hosted{height:48px;padding:0 14px}
.paytrust-field input::placeholder{color:var(--pt-placeholder)}
.paytrust-field input:focus{border-color:var(--pt-focus);box-shadow:0 0 0 3px rgba(255,147,8,.25)}
.paytrust-field--invalid input{border-color:var(--pt-error)}
.paytrust-field--number input{padding-right:110px}
.paytrust-brand{position:absolute;right:14px;top:36px;font-size:13px;color:var(--pt-label);pointer-events:none}
.paytrust-error{margin:0;font-size:12px;color:var(--pt-error)}
.paytrust-error:empty{display:none}
.paytrust-pix{display:flex;flex-direction:column;gap:10px;align-items:flex-start}
.paytrust-pix img{border-radius:14px;background:#fff;padding:8px;border:1px solid var(--pt-border)}
.paytrust-pix label{display:flex;flex-direction:column;gap:6px;width:100%;font-size:13px;color:var(--pt-label)}
.paytrust-pix textarea{font:12px/1.4 ui-monospace,Menlo,monospace;padding:10px;border-radius:10px;border:1px solid var(--pt-border);resize:none;width:100%}
.paytrust-copy{font:inherit;font-size:14px;padding:10px 16px;border-radius:999px;border:0;background:var(--pt-focus);color:#1d1d1f;cursor:pointer}
.paytrust-checkout--busy{opacity:.85}
.paytrust-recovery{display:flex;flex-direction:column;gap:10px;padding:14px;border-radius:14px;background:#fff6f6;border:1px solid #f3c7cb}
.paytrust-recovery-message{margin:0;font-size:14px;color:var(--pt-error)}
.paytrust-recovery-actions{display:flex;gap:8px;flex-wrap:wrap}
.paytrust-recovery-actions button{font:inherit;font-size:14px;padding:10px 16px;border-radius:999px;border:1px solid var(--pt-border);background:var(--pt-bg);color:var(--pt-text);cursor:pointer}
.paytrust-recovery-actions .paytrust-recovery-retry{background:var(--pt-focus);border-color:var(--pt-focus)}
`;

const VARS = {
  color: '--pt-text',
  labelColor: '--pt-label',
  placeholderColor: '--pt-placeholder',
  backgroundColor: '--pt-bg',
  borderColor: '--pt-border',
  borderRadius: '--pt-radius',
  errorColor: '--pt-error',
  focusColor: '--pt-focus',
  fontSize: '--pt-font-size',
};

export function injectStyles(doc) {
  if (doc.getElementById('paytrust-checkout-styles')) return;
  const style = doc.createElement('style');
  style.id = 'paytrust-checkout-styles';
  style.textContent = CSS;
  doc.head.append(style);
}

/** Aplica a aparência da loja como variáveis CSS (lista fechada). */
export function applyAppearance(root, appearance) {
  for (const [k, v] of Object.entries(appearance ?? {})) {
    if (VARS[k] && (typeof v === 'string' || typeof v === 'number') && !/[;{}<>]|url\(/i.test(String(v))) {
      root.style.setProperty(VARS[k], String(v));
    }
  }
}
