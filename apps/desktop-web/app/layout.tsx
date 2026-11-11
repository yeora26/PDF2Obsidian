import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'PDF2Obsidian',
  description: 'Local-first PDF to Obsidian workspace'
};

const themeInitScript = `try{var t=localStorage.getItem('pdf2obsidian.theme');if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        {/* 首屏渲染前应用用户手动选择的主题，避免闪烁 */}
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
