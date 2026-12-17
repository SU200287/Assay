// 按路径判断测试文件，规则移植自 Orca 的 src/shared/git/status/test-code-path.ts；
// 只用于界面过滤「本轮交付」里的测试文件，避免回归脚本和测试 SQL 挤占交付列表。

// 匹配目录段而不是文件名；保留 specs/ 作为生产规格目录，但其中的测试文件名仍会命中。
const TEST_DIRECTORY =
  /(?:^|[/\\])(?:__mocks__|__snapshots__|__tests__|cypress|e2e|spec|tests?|testdata)[/\\]/i

// 只在文件名里匹配，合并各语言生态的测试命名，减少逐条扫描。
const TEST_BASENAME = new RegExp(
  `(?:${[
    /\.(?:test|spec)\.[^./\\]+/, // Chip.test.tsx, git-status.spec.js
    /[-_](?:test|spec)s?\.[^./\\]+/, // handler_test.go, user_spec.rb
    // test_ 只限制在 Python，避免 fixture 或页面目录被误判；test_client.py 仍按测试文件处理。
    /(?:^|[/\\])test_[^./\\]*\.py/,
    /(?:^|[/\\])conftest\.py/,
    /(?:^|[/\\])tests\.py/, // Django/unittest 的 tests 模块（polls/tests.py）
    /\.snap/
  ]
    .map((pattern) => pattern.source)
    .join('|')})$`,
  'i'
)

// 区分大小写地匹配 Test/Tests/Spec 类型后缀，避免 Contest.java、Latest.kt 这类误判。
const TEST_TYPE_NAME_SUFFIX = /(?:Test|Tests|Spec)\.(?:java|kt|kts|scala|groovy|cs|swift|php|rb)$/

/** 同时接受 POSIX 与 Windows 分隔符；git 输出用 `/`，工具上报的路径可能不是。 */
export function isTestCodePath(filePath: string): boolean {
  return (
    TEST_DIRECTORY.test(filePath) ||
    TEST_BASENAME.test(filePath) ||
    TEST_TYPE_NAME_SUFFIX.test(filePath)
  )
}
