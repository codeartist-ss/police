import { createRoot } from 'react-dom/client';
import './styles.css';
import Console from './Console';
import Lab from './Lab';

const p = location.pathname;
if (p.startsWith('/lab')) createRoot(document.getElementById('root')!).render(<Lab />);
else if (p.startsWith('/console')) createRoot(document.getElementById('root')!).render(<Console />);
else location.replace('/wallet/'); // the customer app lives at /wallet/
