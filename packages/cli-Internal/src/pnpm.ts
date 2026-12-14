import os from 'node:os'
import { execSync } from 'node:child_process'
import { parseVersion } from './workspace'
import type { Version } from './workspace'

/** 缓存的pnpm版本 undefined表示尚未获取 */
let PNPM_VERSION: Version | null | undefined

/**
 * 获取当前pnpm版本
 * 在系统临时目录执行 避免项目中不兼容的 pnpm-workspace.yaml 导致命令失败 (pnpm 10.5 以下缺少 packages 字段时任何命令都会报错)
 * @returns 获取失败返回null
 */
export const getPnpmVersion = (): Version | null => {
  if (PNPM_VERSION !== undefined) return PNPM_VERSION
  try {
    const stdout = execSync('pnpm -v', { cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] }).toString()
    PNPM_VERSION = parseVersion(stdout)
  } catch {
    PNPM_VERSION = null
  }
  return PNPM_VERSION
}

/**
 * 获取 pnpm 当前生效的 engine-strict 设置。
 *
 * 在临时目录读取，避免当前项目的 workspace 配置参与结果；这样可以在生成
 * workspace 配置前保留用户通过全局配置或环境变量设置的严格 engines 策略。
 * @returns true/false 表示已知设置，null 表示无法读取
 */
export const getPnpmEngineStrict = (): boolean | null => {
  try {
    const output = execSync('pnpm config get engine-strict', {
      cwd: os.tmpdir(),
      stdio: ['ignore', 'pipe', 'pipe'],
    }).toString().trim().split(/\r?\n/).pop()?.trim().toLowerCase()
    if (output === 'true') return true
    if (output === 'false' || output === 'undefined') return false
  } catch {
    // 无法读取用户配置时不覆盖其可能存在的严格策略。
  }
  return null
}
