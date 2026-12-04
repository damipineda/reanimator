import { ui_title, ui_clip_label, ui_trace_label } from './strings.js';

/**
 * DOM renderer. All side effects (DOM mutations) live here.
 * Receives current state and updates the UI.
 */
export function createRenderer(root) {
  // Build UI structure
  root.innerHTML = `
    <h1>${ui_title}</h1>
    <div id="clip-area" style="position: relative; width: 100%; height: 300px; border: 1px dashed #888; background: #fafafa;">
      <div id="clip-instance" style="
        position: absolute;
        left: 50%; top: 50%;
        transform: translate(-50%, -50%);
        width: 120px; height: 80px;
        background: #4a90d9;
        color: white;
        display: flex; align-items: center; justify-content: center;
        font-family: monospace; font-size: 14px;
        cursor: pointer;
        user-select: none;
        border: 2px solid #2c5f8a;
        box-shadow: 0 2px 6px rgba(0,0,0,0.2);
      ">
        ${ui_clip_label}
      </div>
    </div>
    <div style="margin-top: 16px;">
      <label style="font-weight: bold; display: block; margin-bottom: 4px;">${ui_trace_label}</label>
      <div id="trace-log" style="
        font-family: monospace; font-size: 12px;
        background: #1e1e1e; color: #d4d4d4;
        padding: 8px; max-height: 200px; overflow-y: auto;
        border-radius: 4px; white-space: pre-wrap;
      "></div>
    </div>
  `;

  const clipEl = root.querySelector('#clip-instance');
  const traceLogEl = root.querySelector('#trace-log');

  return {
    clipEl,
    traceLogEl,
    render(state) {
      // Render trace log (newest at bottom)
      traceLogEl.textContent = state.traces
        .map(t => t.letter)
        .join(' ');
      traceLogEl.scrollTop = traceLogEl.scrollHeight;
    }
  };
}
