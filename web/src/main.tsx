import { createRoot } from 'react-dom/client';
import './styles.css';
import App from './App';
import Console from './Console';
import Lab from './Lab';

const p = location.pathname;
createRoot(document.getElementById('root')!).render(p.startsWith('/lab') ? <Lab /> : p.startsWith('/console') ? <Console /> : <App />);
