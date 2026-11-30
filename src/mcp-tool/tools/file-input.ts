import { validateFilePath } from '../../utils/validation.js';

/**
 * 读取工具入参中的文件：fileData（base64）优先，其次 filePath（本地路径，经 validateFilePath 校验）。
 * 都未提供时返回 null，由调用方决定是否允许改用 URL 等其他来源。
 */
export async function loadFileInput(
  input: { filePath?: string; fileData?: string; fileName?: string },
  options: { defaultFileName: string; maxBytes: number; label: string },
): Promise<{ data: Buffer; fileName: string } | null> {
  let data: Buffer;
  let fileName: string;

  if (input.fileData) {
    data = Buffer.from(input.fileData, 'base64');
    fileName = input.fileName || options.defaultFileName;
  } else if (input.filePath) {
    const resolvedPath = validateFilePath(input.filePath);
    const { readFile } = await import('fs/promises');
    data = await readFile(resolvedPath);
    fileName = input.fileName || resolvedPath.split('/').pop() || options.defaultFileName;
  } else {
    return null;
  }

  if (data.length === 0) {
    throw new Error(`${options.label}内容为空`);
  }
  if (data.length > options.maxBytes) {
    const max = (options.maxBytes / 1024 / 1024).toFixed(2);
    const actual = (data.length / 1024 / 1024).toFixed(2);
    throw new Error(`${options.label}过大（${actual}MB），上限 ${max}MB`);
  }
  return { data, fileName };
}
