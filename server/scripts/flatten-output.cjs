const {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
} = require('node:fs')
const { join, resolve } = require('node:path')

const outputDirectory = resolve(__dirname, '..', 'dist')
const sourceDirectory = join(outputDirectory, 'server', 'src')

if (!existsSync(sourceDirectory)) {
  throw new Error('TypeScript server output was not found.')
}

function copyDirectoryContents(source, destination) {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const sourcePath = join(source, entry.name)
    const destinationPath = join(destination, entry.name)
    if (entry.isDirectory()) {
      mkdirSync(destinationPath, { recursive: true })
      copyDirectoryContents(sourcePath, destinationPath)
    } else {
      copyFileSync(sourcePath, destinationPath)
    }
  }
}

copyDirectoryContents(sourceDirectory, outputDirectory)
