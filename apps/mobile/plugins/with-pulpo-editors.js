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
    const task = `
// Pulpo's origin-locked editor pages are native resources, never Metro assets.
def editorAssets = layout.buildDirectory.dir("generated/pulpoEditorAssets")
android.sourceSets.main.assets.srcDir(editorAssets)
def bundlePulpoEditors = tasks.register("bundlePulpoEditors", Exec) {
    def mobile = rootProject.file("..")
    def repo = rootProject.file("../../..")
    def node = providers.environmentVariable("NODE_BINARY").getOrElse("node")
    def pages = editorAssets.get().dir("pulpo-editors").asFile
    inputs.property("node", node)
    inputs.files(fileTree(mobile) {
        include "editor/**", "scripts/build-doc-editor.mjs", "scripts/doc-editor-inputs.mjs"
        include "src/features/files/editor/base64.ts", "src/features/files/editor/protocol.ts"
        include "src/features/files/editor/editorPages.generated.ts"
        exclude "editor/dist/**"
    })
    inputs.files(fileTree(repo) {
        include "package-lock.json", "packages/contracts/src/doc-kinds.ts"
        include "packages/client-core/src/doc-editor/**", "packages/client-core/src/doc-schema/**"
        include "packages/office/src/**", "apps/web/src/features/office/**"
    })
    outputs.dir(pages)
    workingDir mobile
    commandLine node, "scripts/build-doc-editor.mjs", pages
}
preBuild.dependsOn(bundlePulpoEditors)
`
    const previous = /\n\/\/ Pulpo's origin-locked editor pages[^]*?preBuild\.dependsOn\(bundlePulpoEditors\)\n?/
    const { contents } = mod.modResults
    mod.modResults.contents = previous.test(contents) ? contents.replace(previous, task) : contents + task
    return mod
  })
}
