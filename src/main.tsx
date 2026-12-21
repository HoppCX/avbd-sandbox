// Temporary entry: the interface with invented data. The application's own entry replaces it.
import { startMock } from './ui/mock/main.ts';

startMock(document.querySelector<HTMLCanvasElement>('#view')!, document.querySelector<HTMLElement>('#ui')!);
