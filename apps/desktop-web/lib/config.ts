import { readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  formatConfigError,
  loadConfig,
  normalizeRawConfigData,
  parseConfigObject,
  validateRuntimeConfig,
  type AppConfig,
  type RawConfigData,
  type RuntimeValidationOptions
} from '@pdf2obsidian/core';
import YAML from 'yaml';
import { exists, getConfigPath, getExampleConfigPath } from './paths';

export type LocalConfigData = RawConfigData;

export interface LocalConfigResponse {
  raw: string;
  data: LocalConfigData;
  path: string;
  exists: boolean;
  valid: boolean;
  error?: string;
}

export async function readLocalConfig(): Promise<LocalConfigResponse> {
  const configPath = await getConfigPath();
  const configExists = await exists(configPath);
  const raw = await readFile(configExists ? configPath : await getExampleConfigPath(), 'utf8');
  const data = normalizeRawConfigData(parseConfigData(raw));

  try {
    if (configExists) {
      await loadConfig(configPath);
    }

    return {
      raw,
      data,
      path: configPath,
      exists: configExists,
      valid: configExists
    };
  } catch (error) {
    return {
      raw,
      data,
      path: configPath,
      exists: configExists,
      valid: false,
      error: formatConfigError(error)
    };
  }
}

export async function writeLocalConfig(raw: string): Promise<LocalConfigResponse> {
  return writeLocalConfigRaw(raw);
}

export async function writeLocalConfigData(data: LocalConfigData): Promise<LocalConfigResponse> {
  return writeLocalConfigRaw(YAML.stringify(normalizeRawConfigData(data)));
}

async function writeLocalConfigRaw(raw: string): Promise<LocalConfigResponse> {
  const configPath = await getConfigPath();
  const data = normalizeRawConfigData(parseConfigData(raw));
  const serialized = YAML.stringify(data);

  try {
    // 直接在内存校验，避免写临时文件
    parseConfigObject(data, dirname(configPath));
  } catch (error) {
    return {
      raw: serialized,
      data,
      path: configPath,
      exists: await exists(configPath),
      valid: false,
      error: formatConfigError(error)
    };
  }

  await writeFile(configPath, serialized, 'utf8');
  return readLocalConfig();
}

export async function loadLocalAppConfig(): Promise<AppConfig> {
  const configPath = await getConfigPath();
  if (!(await exists(configPath))) {
    throw new Error('配置文件不存在。请先在设置中保存配置。');
  }

  return loadConfig(configPath);
}

export function validateLocalRuntimeConfig(config: AppConfig, options?: RuntimeValidationOptions): void {
  validateRuntimeConfig(config, options);
}

function parseConfigData(raw: string): LocalConfigData {
  const parsed = YAML.parse(raw);
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? parsed as LocalConfigData
    : {};
}
