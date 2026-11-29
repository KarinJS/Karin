import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPnpmVersion } from './pnpm'
import { createWorkspace, init } from './init'
import { BUILD_DEPENDENCIES, parseVersion, readYamlFile } from './workspace'

vi.mock('./pnpm', () => ({ getPnpmVersion: vi.fn() }))
vi.mock('node:child_process', () => ({ execSync: vi.fn() }))

const mockPnpm = (version: string | null) => {
  vi.mocked(getPnpmVersion).mockReturnValue(version ? parseVersion(version) : null)
}

/** 旧版 karin init 生成的配置 用户额外加入了 better-sqlite3 与自定义的安全配置 */
const LEGACY_WORKSPACE = [
  '# 用户注释',
  'lockfile: false',
  'packages:',
  '  - plugins/*',
  'onlyBuiltDependencies:',
  '  - sharp',
  '  - better-sqlite3',
  'publicHoistPattern:',
  '  - "*sqlite3*"',
  '  - "*express*"',
  'strictDepBuilds: true',
  'minimumReleaseAge: 1440',
  '',
].join('\n')

describe('createWorkspace', () => {
  let dir: string
  let file: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karin-init-'))
    file = path.join(dir, 'pnpm-workspace.yaml')
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('pnpm 12: 迁移旧白名单并移除 onlyBuiltDependencies 保留用户配置与注释', () => {
    mockPnpm('12.9.1')
    fs.writeFileSync(file, LEGACY_WORKSPACE)

    createWorkspace(false, dir)

    const data = readYamlFile(file)
    expect(data).not.toHaveProperty('onlyBuiltDependencies')
    expect(data.allowBuilds).toMatchObject({ sharp: true, 'better-sqlite3': true })
    expect(data.strictDepBuilds).toBe(true)
    expect(data.minimumReleaseAge).toBe(1440)
    expect(data.blockExoticSubdeps).toBe(false)
    expect(fs.readFileSync(file, 'utf-8')).toContain('# 用户注释')
  })

  it('pnpm 10: 保留 onlyBuiltDependencies 并补全内置构建依赖', () => {
    mockPnpm('10.20.0')
    fs.writeFileSync(file, LEGACY_WORKSPACE)

    createWorkspace(false, dir)

    const data = readYamlFile(file)
    expect(data.onlyBuiltDependencies).toEqual(expect.arrayContaining(['better-sqlite3', ...BUILD_DEPENDENCIES]))
    expect(data.allowBuilds).toMatchObject({ 'better-sqlite3': true })
  })

  it('pnpm 9: 新项目写入 packages 字段', () => {
    mockPnpm('9.15.9')
    createWorkspace(false, dir)
    expect(readYamlFile(file).packages).toEqual(['plugins/*'])
  })

  it('获取pnpm版本失败时保留 onlyBuiltDependencies', () => {
    mockPnpm(null)
    createWorkspace(true, dir)
    const data = readYamlFile(file)
    expect(data.packages).toEqual([])
    expect(data.onlyBuiltDependencies).toEqual(BUILD_DEPENDENCIES)
  })

  it('重复执行时不修改文件', () => {
    mockPnpm('12.9.1')
    fs.writeFileSync(file, LEGACY_WORKSPACE)
    createWorkspace(false, dir)
    const first = fs.readFileSync(file, 'utf-8')
    createWorkspace(false, dir)
    expect(fs.readFileSync(file, 'utf-8')).toBe(first)
  })
})

describe('init', () => {
  let dir: string
  let originalCwd: string
  let originalEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'karin-workspace-init-'))
    originalCwd = process.cwd()
    originalEnv = { ...process.env }
    vi.mocked(execSync).mockReset()
    mockPnpm('12.23.0')
    process.env.NODE_ENV = 'development'
  })

  afterEach(() => {
    process.chdir(originalCwd)
    process.env = originalEnv
    fs.rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  const runInit = async (cwd: string, initCwd: string) => {
    process.chdir(cwd)
    process.env.INIT_CWD = initCwd
    process.env.npm_package_json = path.join(cwd, 'package.json')
    await init()
  }

  const mockCliDefaultConfig = () => {
    vi.spyOn(fs, 'readdirSync').mockImplementation(() => ['config.json'] as unknown as ReturnType<typeof fs.readdirSync>)
    vi.spyOn(fs, 'copyFileSync').mockImplementation((_source, target) => {
      fs.writeFileSync(target, '{}')
    })
  }

  it('initializes the filtered workspace package without changing its root or reinstalling dependencies', async () => {
    const packageDir = path.join(dir, 'packages', 'adapter')
    fs.mkdirSync(path.join(packageDir, 'src'), { recursive: true })
    const rootPackage = JSON.stringify({ name: 'adapter-workspace', scripts: { dev: 'pnpm --filter adapter dev' } }, null, 2)
    const packageManifest = JSON.stringify({ name: 'adapter', scripts: { dev: 'tsx src/app.ts' } }, null, 2)
    const workspaceFile = 'packages:\n  - packages/*\ncustomSetting: true\n'
    fs.writeFileSync(path.join(dir, 'package.json'), rootPackage)
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), workspaceFile)
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
    fs.writeFileSync(path.join(packageDir, 'package.json'), packageManifest)
    vi.mocked(execSync).mockReturnValue(Buffer.from(packageDir))
    mockCliDefaultConfig()

    await runInit(packageDir, dir)

    expect(fs.existsSync(path.join(packageDir, '.env'))).toBe(true)
    expect(fs.existsSync(path.join(packageDir, '@karinjs', 'config'))).toBe(true)
    expect(fs.existsSync(path.join(packageDir, '@karinjs', 'config', 'config.json'))).toBe(true)
    expect(fs.existsSync(path.join(dir, '.env'))).toBe(false)
    expect(fs.existsSync(path.join(dir, '@karinjs'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).toBe(rootPackage)
    expect(fs.readFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'utf-8')).toBe(workspaceFile)
    expect(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf-8')).toBe(packageManifest)
    expect(fs.existsSync(path.join(packageDir, 'pnpm-workspace.yaml'))).toBe(false)
    expect(execSync).toHaveBeenCalledWith('pnpm --recursive list --depth=-1 --parseable', {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    expect(execSync).not.toHaveBeenCalledWith('pnpm install --force', expect.anything())
  })

  it('recognizes a workspace package when pnpm was started from that package directory', async () => {
    const packageDir = path.join(dir, 'packages', 'adapter')
    fs.mkdirSync(path.join(packageDir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    fs.writeFileSync(path.join(packageDir, 'package.json'), '{"name":"adapter"}')
    vi.mocked(execSync).mockReturnValue(Buffer.from(packageDir))
    mockCliDefaultConfig()

    await runInit(packageDir, packageDir)

    expect(fs.existsSync(path.join(packageDir, '.env'))).toBe(true)
    expect(fs.existsSync(path.join(dir, '.env'))).toBe(false)
    expect(fs.existsSync(path.join(packageDir, 'pnpm-workspace.yaml'))).toBe(false)
    expect(execSync).toHaveBeenCalledWith('pnpm --recursive list --depth=-1 --parseable', {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    expect(execSync).not.toHaveBeenCalledWith('pnpm install --force', expect.anything())
  })

  it('force initialization regenerates package runtime files without deleting its entry point', async () => {
    const packageDir = path.join(dir, 'packages', 'adapter')
    const entryPoint = path.join(packageDir, 'src', 'app.ts')
    const packageManifest = '{"name":"adapter"}'
    fs.mkdirSync(path.dirname(entryPoint), { recursive: true })
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    fs.writeFileSync(entryPoint, 'import("node-karin/start")')
    fs.writeFileSync(path.join(packageDir, 'package.json'), packageManifest)
    fs.mkdirSync(path.join(packageDir, '@karinjs', 'config'), { recursive: true })
    fs.writeFileSync(path.join(packageDir, '@karinjs', 'config', 'config.json'), '{"old":true}')
    fs.writeFileSync(path.join(packageDir, '.env'), 'OLD_VALUE=true')
    vi.mocked(execSync).mockReturnValue(Buffer.from(packageDir))
    mockCliDefaultConfig()
    const originalEntryPoint = fs.readFileSync(entryPoint, 'utf-8')

    process.chdir(packageDir)
    process.env.INIT_CWD = dir
    process.env.npm_package_json = path.join(packageDir, 'package.json')
    await init(true)

    expect(fs.readFileSync(entryPoint, 'utf-8')).toBe(originalEntryPoint)
    expect(fs.readFileSync(path.join(packageDir, '.env'), 'utf-8')).toContain('HTTP_ENABLE=true')
    expect(fs.readFileSync(path.join(packageDir, '.env'), 'utf-8')).not.toContain('OLD_VALUE')
    expect(fs.readFileSync(path.join(packageDir, '@karinjs', 'config', 'config.json'), 'utf-8')).toBe('{}')
    expect(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf-8')).toBe(packageManifest)
    expect(execSync).not.toHaveBeenCalledWith('pnpm install --force', expect.anything())
  })

  it('keeps a package excluded from the enclosing workspace on the standalone initialization path', async () => {
    const packageDir = path.join(dir, 'excluded')
    fs.mkdirSync(path.join(packageDir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    fs.writeFileSync(path.join(packageDir, 'package.json'), '{"name":"standalone"}')
    fs.writeFileSync(path.join(packageDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
    vi.mocked(execSync).mockReturnValue(Buffer.from(path.join(dir, 'packages', 'adapter')))
    mockCliDefaultConfig()

    await runInit(packageDir, packageDir)

    expect(fs.existsSync(path.join(packageDir, '.env'))).toBe(true)
    expect(fs.existsSync(path.join(packageDir, 'pnpm-workspace.yaml'))).toBe(true)
    expect(fs.existsSync(path.join(dir, '.env'))).toBe(false)
    expect(execSync).toHaveBeenCalledWith('pnpm install --force', {
      stdio: 'inherit',
      cwd: packageDir,
    })
  })

  it('keeps the existing initialization flow when started at the workspace root', async () => {
    const workspaceFile = path.join(dir, 'pnpm-workspace.yaml')
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"workspace-root"}')
    fs.writeFileSync(workspaceFile, 'packages:\n  - packages/*\n')
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
    mockCliDefaultConfig()

    await runInit(dir, dir)

    expect(fs.existsSync(path.join(dir, '.env'))).toBe(true)
    expect(fs.existsSync(path.join(dir, '.npmrc'))).toBe(true)
    expect(execSync).toHaveBeenCalledWith('pnpm install --force', {
      stdio: 'inherit',
      cwd: dir,
    })
  })

  it('keeps the existing initialization flow for a standalone project', async () => {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"standalone"}')
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
    mockCliDefaultConfig()

    await runInit(dir, dir)

    expect(fs.existsSync(path.join(dir, '.env'))).toBe(true)
    expect(fs.existsSync(path.join(dir, '.npmrc'))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))).toBe(true)
    expect(execSync).toHaveBeenCalledWith('pnpm install --force', {
      stdio: 'inherit',
      cwd: dir,
    })
  })
})
