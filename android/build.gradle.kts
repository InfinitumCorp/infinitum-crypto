plugins { kotlin("jvm") version "2.0.21" }
repositories { mavenCentral() }
dependencies {
    testImplementation(kotlin("test"))
    testImplementation("org.json:json:20240303")
}
kotlin { jvmToolchain(17) }
tasks.test { useJUnitPlatform(); workingDir = projectDir }
