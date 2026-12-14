const { withXcodeProject, withAppBuildGradle } = require('expo/config-plugins')

// Build into the product, including incremental native builds that skip prebuild.
module.exports = function withPulpoEditors(config) {
  withXcodeProject(config, (mod) => {
    const project = mod.modResults
    const name = 'Bundle Pulpo editors'
    if (!Object.values(project.hash.project.objects.PBXShellScriptBuildPhase ?? {}).includes(name)) {
      const script = [
        'set -e',
        'cd "$PROJECT_DIR/.."',
        '[ ! -f ios/.xcode.env ] || . ios/.xcode.env',
        '[ ! -f ios/.xcode.env.local ] || . ios/.xcode.env.local',
        '"${NODE_BINARY:-node}" scripts/build-doc-editor.mjs "$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/PulpoEditors"',
      ].join('\n')
      project.addBuildPhase([], 'PBXShellScriptBuildPhase', name, project.getFirstTarget().uuid, {
        shellPath: '/bin/sh', shellScript: script.replace(/\n/g, '\\n'),
      })
    }
    return mod
  })
  return withAppBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes('bundlePulpoEditors')) mod.modResults.contents += `
// Pulpo's origin-locked editor pages are native resources, never Metro assets.
def editorAssets = layout.buildDirectory.dir("generated/pulpoEditorAssets")
android.sourceSets.main.assets.srcDir(editorAssets)
def bundlePulpoEditors = tasks.register("bundlePulpoEditors", Exec) {
    workingDir rootProject.file("..")
    commandLine "node", "scripts/build-doc-editor.mjs", editorAssets.get().dir("pulpo-editors").asFile
}
preBuild.dependsOn(bundlePulpoEditors)
`
    return mod
  })
}
