import '@fontsource-variable/manrope';
import '@fontsource/hind-siliguri/400.css';
import '@fontsource/hind-siliguri/600.css';
import './style.css';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { TextProvider } from './text';
import { ToastArea } from './ui';

createRoot(document.getElementById('root')!).render(
  <TextProvider><ToastArea><BrowserRouter><App /></BrowserRouter></ToastArea></TextProvider>,
);
