const fs = require('node:fs/promises')
const path = require('node:path')
const { withDangerousMod } = require('expo/config-plugins')

const GRADLE_VERSION = '8.14.3'
const REQUIRED_GRADLE_PROPERTIES = {
  'org.gradle.workers.max': '2',
  'kotlin.compiler.execution.strategy': 'in-process',
}

function setGradleProperty(contents, name, value) {
  const propertyLine = new RegExp(`^${name.replaceAll('.', '\\.')}=.*$`, 'm')

  if (propertyLine.test(contents)) {
    return contents.replace(propertyLine, `${name}=${value}`)
  }

  return `${contents.trimEnd()}\n${name}=${value}\n`
}

module.exports = function withCompatibleAndroidGradle(config) {
  return withDangerousMod(config, [
    'android',
    async (androidConfig) => {
      const wrapperPath = path.join(
        androidConfig.modRequest.platformProjectRoot,
        'gradle',
        'wrapper',
        'gradle-wrapper.properties',
      )
      const contents = await fs.readFile(wrapperPath, 'utf8')
      const distributionLine = /^distributionUrl=.*$/m

      if (!distributionLine.test(contents)) {
        throw new Error(`Gradle wrapper distribution URL is missing from ${wrapperPath}`)
      }

      const updatedContents = contents.replace(
        distributionLine,
        `distributionUrl=https\\://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip`,
      )
      await fs.writeFile(wrapperPath, updatedContents, 'utf8')

      const propertiesPath = path.join(
        androidConfig.modRequest.platformProjectRoot,
        'gradle.properties',
      )
      let properties = await fs.readFile(propertiesPath, 'utf8')

      for (const [name, value] of Object.entries(REQUIRED_GRADLE_PROPERTIES)) {
        properties = setGradleProperty(properties, name, value)
      }

      await fs.writeFile(propertiesPath, properties, 'utf8')

      return androidConfig
    },
  ])
}
