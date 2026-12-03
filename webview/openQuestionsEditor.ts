/*
 * The open questions editor webview of VS Code: the view shared with the IntelliJ plugin,
 * with messages travelling through the webview API.
 */
import './openQuestionsEditor.css';
import { Inbound, OpenQuestionsEditor } from './openQuestionsView';

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
};

const vscode = acquireVsCodeApi();
const editor = new OpenQuestionsEditor(document.getElementById('root')!, {
  send: (message) => vscode.postMessage(message),
});
window.addEventListener('message', (event: MessageEvent<Inbound>) => editor.receive(event.data));
editor.start();
