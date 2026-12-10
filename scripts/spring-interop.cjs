// Compares the Nest client with Spring Cloud Config 4.3 on the fixture repository.
// Requires JDK 17+ and Maven on PATH. Dependencies come from the local Maven cache.
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');

const root = join(__dirname, '..');
const fixture = join(root, 'test/fixtures/spring-config');
const shell = process.platform === 'win32';
const run = (command, args, cwd = root) => execFileSync(command, args, { cwd, stdio: 'inherit', shell });

run('mvn', [
  '-q', '-B', '-f', join(fixture, 'pom.xml'), 'compile', 'dependency:build-classpath',
  '-Dmdep.outputFile=' + join(fixture, 'target/classpath.txt'),
]);
run('npm', ['run', 'build']);
run(process.execPath, [join(fixture, 'compare.cjs')]);
