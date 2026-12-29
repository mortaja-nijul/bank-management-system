import '@fontsource-variable/manrope';
import '@fontsource/hind-siliguri/400.css';
import '@fontsource/hind-siliguri/600.css';
import '../src/style.css';
import { useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { App } from '../src/App';
import { TextProvider } from '../src/text';
import { ToastArea, useToast } from '../src/ui';

function PreviewNotes({ children }: { children: ReactNode }) {
  const toast = useToast();
  useEffect(() => {
    const show = () => toast('The PDF works in the full app. This preview cannot download files.');
    window.addEventListener('preview-note', show);
    return () => window.removeEventListener('preview-note', show);
  }, [toast]);
  return children;
}
createRoot(document.getElementById('root')!).render(
  <TextProvider><ToastArea><PreviewNotes><MemoryRouter><App /></MemoryRouter></PreviewNotes></ToastArea></TextProvider>,
);
