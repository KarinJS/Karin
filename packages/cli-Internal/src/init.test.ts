import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getPnpmEngineStrict, getPnpmVersion } from './pnpm'
import { createWorkspace, init } from './init'
import { BUILD_DEPENDENCIES, parseVersion, readYamlFile } from './workspace'

vi.mock('./pnpm', () => ({ getPnpmEngineStrict: vi.fn(), getPnpmVersion: vi.fn() }))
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

  it('pnpm 11+ 保留用户全局 engineStrict 设置', () => {
    mockPnpm('12.9.1')
    vi.mocked(getPnpmEngineStrict).mockReturnValue(true)

    createWorkspace(false, dir)

    expect(readYamlFile(file)).not.toHaveProperty('engineStrict')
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

  const runInit = async (cwd: string, initCwd: string, withPackageJson = true) => {
    process.chdir(cwd)
    process.env.INIT_CWD = initCwd
    if (withPackageJson) {
      process.env.npm_package_json = path.join(cwd, 'package.json')
    } else {
      delete process.env.npm_package_json
    }
    await init()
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

    await runInit(packageDir, dir)

    expect(fs.existsSync(path.join(packageDir, '.env'))).toBe(true)
    expect(fs.existsSync(path.join(packageDir, '@karinjs', 'config'))).toBe(true)
    expect(fs.existsSync(path.join(packageDir, '@karinjs', 'config', 'config.json'))).toBe(true)
    expect(fs.readdirSync(path.join(packageDir, '@karinjs', 'config')).filter(file => file.endsWith('.json'))).toHaveLength(7)
    expect(fs.existsSync(path.join(packageDir, 'index.mjs'))).toBe(true)
    expect(fs.readFileSync(path.join(packageDir, 'src', 'app.ts'), 'utf-8')).toBe("import('node-karin/start')")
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

  it('recognizes pnpm 9 filtered run packages without npm_package_json', async () => {
    const packageDir = path.join(dir, 'packages', 'adapter')
    const rootPackage = '{"name":"adapter-workspace"}'
    const workspaceFile = 'packages:\n  - packages/*\n'
    fs.mkdirSync(packageDir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), rootPackage)
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), workspaceFile)
    fs.writeFileSync(path.join(packageDir, 'package.json'), '{"name":"adapter"}')
    vi.mocked(execSync).mockReturnValue(Buffer.from(packageDir))

    await runInit(packageDir, dir, false)

    expect(fs.existsSync(path.join(packageDir, '@karinjs', 'config', 'config.json'))).toBe(true)
    expect(fs.existsSync(path.join(packageDir, '.env'))).toBe(true)
    expect(fs.existsSync(path.join(packageDir, 'index.mjs'))).toBe(true)
    expect(fs.existsSync(path.join(dir, '@karinjs'))).toBe(false)
    expect(fs.existsSync(path.join(dir, '.env'))).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).toBe(rootPackage)
    expect(fs.readFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'utf-8')).toBe(workspaceFile)
  })

  it('stops before writing when workspace package discovery fails', async () => {
    const packageDir = path.join(dir, 'packages', 'adapter')
    const rootPackage = '{"name":"adapter-workspace"}'
    const packageManifest = '{"name":"adapter","type":"commonjs"}'
    fs.mkdirSync(packageDir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), rootPackage)
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    fs.writeFileSync(path.join(packageDir, 'package.json'), packageManifest)
    vi.mocked(execSync).mockImplementation(() => {
      throw new Error('pnpm is unavailable')
    })

    await expect(runInit(packageDir, dir)).rejects.toThrow('无法确认当前目录是否属于 pnpm workspace')

    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')).toBe(rootPackage)
    expect(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf-8')).toBe(packageManifest)
    expect(fs.existsSync(path.join(packageDir, '@karinjs'))).toBe(false)
    expect(fs.existsSync(path.join(packageDir, '.env'))).toBe(false)
  })

  it('recognizes a workspace package when pnpm was started from that package directory', async () => {
    const packageDir = path.join(dir, 'packages', 'adapter')
    fs.mkdirSync(path.join(packageDir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    fs.writeFileSync(path.join(packageDir, 'package.json'), '{"name":"adapter"}')
    vi.mocked(execSync).mockReturnValue(Buffer.from(packageDir))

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

  it('force initialization preserves entry points and persistent user data', async () => {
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
    fs.mkdirSync(path.join(packageDir, '@karinjs', 'data'), { recursive: true })
    fs.writeFileSync(path.join(packageDir, '@karinjs', 'data', 'sentinel.txt'), 'keep-data')
    fs.mkdirSync(path.join(packageDir, '@karinjs', 'logs'), { recursive: true })
    fs.writeFileSync(path.join(packageDir, '@karinjs', 'logs', 'sentinel.log'), 'keep-log')
    vi.mocked(execSync).mockReturnValue(Buffer.from(packageDir))
    const originalEntryPoint = fs.readFileSync(entryPoint, 'utf-8')

    process.chdir(packageDir)
    process.env.INIT_CWD = dir
    process.env.npm_package_json = path.join(packageDir, 'package.json')
    await init(true)

    expect(fs.readFileSync(entryPoint, 'utf-8')).toBe(originalEntryPoint)
    expect(fs.readFileSync(path.join(packageDir, '.env'), 'utf-8')).toContain('HTTP_ENABLE=true')
    expect(fs.readFileSync(path.join(packageDir, '.env'), 'utf-8')).toContain('OLD_VALUE=true')
    expect(JSON.parse(fs.readFileSync(path.join(packageDir, '@karinjs', 'config', 'config.json'), 'utf-8'))).toMatchObject({ old: true })
    expect(fs.readFileSync(path.join(packageDir, '@karinjs', 'data', 'sentinel.txt'), 'utf-8')).toBe('keep-data')
    expect(fs.readFileSync(path.join(packageDir, '@karinjs', 'logs', 'sentinel.log'), 'utf-8')).toBe('keep-log')
    expect(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf-8')).toBe(packageManifest)
    expect(execSync).not.toHaveBeenCalledWith('pnpm install --force', expect.anything())
  })

  it('refuses to write configuration through a symlink outside the project', async () => {
    const outside = path.join(dir, 'outside.json')
    const projectDir = path.join(dir, 'project')
    fs.mkdirSync(path.join(projectDir, '@karinjs'), { recursive: true })
    fs.writeFileSync(outside, '{"untouched":true}')
    fs.symlinkSync(outside, path.join(projectDir, '@karinjs', 'config'))
    fs.writeFileSync(path.join(projectDir, 'package.json'), '{"name":"unsafe-project"}')
    process.chdir(projectDir)
    process.env.INIT_CWD = projectDir
    process.env.npm_package_json = path.join(projectDir, 'package.json')

    await expect(init()).rejects.toThrow('符号链接')
    expect(fs.readFileSync(outside, 'utf-8')).toBe('{"untouched":true}')
  })

  it.each(['.env', '@karinjs/config/config.json'])('refuses a symlinked file even during forced initialization: %s', async (relative) => {
    const projectDir = path.join(dir, 'project')
    const target = path.join(projectDir, relative)
    const outside = path.join(dir, 'outside.txt')
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(outside, '{"untouched":true}')
    fs.symlinkSync(outside, target)
    fs.writeFileSync(path.join(projectDir, 'package.json'), '{"name":"unsafe-project"}')
    process.chdir(projectDir)
    process.env.INIT_CWD = projectDir

    await expect(init(true)).rejects.toThrow('符号链接')
    expect(fs.readFileSync(outside, 'utf-8')).toBe('{"untouched":true}')
    expect(fs.lstatSync(target).isSymbolicLink()).toBe(true)
  })

  it('preserves standalone entry code, credentials, logs and data when forced', async () => {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"standalone"}')
    fs.writeFileSync(path.join(dir, 'index.mjs'), '// custom entry\n')
    fs.writeFileSync(path.join(dir, '.env'), 'HTTP_AUTH_KEY=existing-key\nHTTP_HOST=192.0.2.1\n')
    for (const folder of ['data', 'logs', 'resource']) {
      fs.mkdirSync(path.join(dir, '@karinjs', folder), { recursive: true })
      fs.writeFileSync(path.join(dir, '@karinjs', folder, 'sentinel'), folder)
    }
    process.chdir(dir)
    process.env.INIT_CWD = dir

    await init(true)

    expect(fs.readFileSync(path.join(dir, 'index.mjs'), 'utf-8')).toBe('// custom entry\n')
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf-8')).toContain('HTTP_AUTH_KEY=existing-key')
    expect(fs.readFileSync(path.join(dir, '.env'), 'utf-8')).toContain('HTTP_HOST=192.0.2.1')
    for (const folder of ['data', 'logs', 'resource']) {
      expect(fs.readFileSync(path.join(dir, '@karinjs', folder, 'sentinel'), 'utf-8')).toBe(folder)
    }
  })

  it('backs up invalid configuration and restores defaults during forced initialization', async () => {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"standalone"}')
    fs.mkdirSync(path.join(dir, '@karinjs', 'config'), { recursive: true })
    fs.writeFileSync(path.join(dir, '@karinjs', 'config', 'config.json'), '{invalid json')
    process.chdir(dir)
    process.env.INIT_CWD = dir

    await init(true)

    const config = path.join(dir, '@karinjs', 'config', 'config.json')
    const backups = fs.readdirSync(path.dirname(config)).filter(file => file.startsWith('.config.json.invalid-'))
    expect(JSON.parse(fs.readFileSync(config, 'utf-8'))).toBeDefined()
    expect(backups).toHaveLength(1)
    expect(fs.readFileSync(path.join(path.dirname(config), backups[0]!), 'utf-8')).toBe('{invalid json')
  })

  it('does not replace a configuration path when reading it fails', async () => {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"standalone"}')
    fs.mkdirSync(path.join(dir, '@karinjs', 'config', 'config.json'), { recursive: true })
    process.chdir(dir)
    process.env.INIT_CWD = dir

    await expect(init(true)).rejects.toThrow()

    expect(fs.statSync(path.join(dir, '@karinjs', 'config', 'config.json')).isDirectory()).toBe(true)
    expect(fs.readdirSync(path.join(dir, '@karinjs', 'config'))).not.toContain('.config.json.invalid-')
  })

  it('keeps a package excluded from the enclosing workspace on the standalone initialization path', async () => {
    const packageDir = path.join(dir, 'excluded')
    fs.mkdirSync(path.join(packageDir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'packages:\n  - packages/*\n')
    fs.writeFileSync(path.join(packageDir, 'package.json'), '{"name":"standalone"}')
    fs.writeFileSync(path.join(packageDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
    vi.mocked(execSync).mockReturnValue(Buffer.from(path.join(dir, 'packages', 'adapter')))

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

    await runInit(dir, dir)

    expect(fs.existsSync(path.join(dir, '.env'))).toBe(true)
    const env = fs.readFileSync(path.join(dir, '.env'), 'utf-8')
    expect(env).toContain('HTTP_HOST=0.0.0.0')
    expect(env.match(/HTTP_AUTH_KEY=([a-f0-9]{64})/)?.[1]).toHaveLength(64)
    expect(fs.existsSync(path.join(dir, '.npmrc'))).toBe(true)
    expect(execSync).toHaveBeenCalledWith('pnpm install --force', {
      stdio: 'inherit',
      cwd: dir,
    })
  })

  it('keeps the existing initialization flow for a standalone project', async () => {
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"standalone"}')
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')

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
