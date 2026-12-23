import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/noto-sans-ethiopic';
import './styles.css';
import { App } from './App.tsx';
import { restoreTheme } from './theme.tsx';

restoreTheme();
createRoot(document.getElementById('root')!).render(<App />);
