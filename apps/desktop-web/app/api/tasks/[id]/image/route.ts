import { readFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { NextResponse } from 'next/server';
import { loadLocalAppConfig } from '../../../../../lib/config';
import { getLocalTask } from '../../../../../lib/local-tasks';

export const runtime = 'nodejs';

const contentTypes: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp'
};

// 只提供该任务论文目录下图片目录里的图片：相对路径解析后必须仍在图片目录内
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const task = await getLocalTask(id);
  if (!task?.result) {
    return NextResponse.json({ error: '任务产物不存在' }, { status: 404 });
  }

  const relativePath = new URL(request.url).searchParams.get('path') ?? '';
  const contentType = contentTypes[extname(relativePath).toLowerCase()];
  if (!relativePath || !contentType) {
    return NextResponse.json({ error: '不支持的图片类型' }, { status: 400 });
  }

  const config = await loadLocalAppConfig();
  const noteDir = dirname(task.result.translatedNotePath);
  const imageRoot = resolve(join(noteDir, config.vault.imageDirName));
  const target = resolve(noteDir, relativePath);
  if (!target.startsWith(imageRoot + sep)) {
    return NextResponse.json({ error: '图片不在论文图片目录内' }, { status: 400 });
  }

  try {
    const content = await readFile(target);
    return new Response(new Uint8Array(content), {
      headers: { 'Content-Type': contentType, 'Cache-Control': 'private, max-age=300' }
    });
  } catch {
    return NextResponse.json({ error: '图片不存在' }, { status: 404 });
  }
}
