---
name: kotlin-testing
description: "Kotlin testing patterns with Kotest, MockK, coroutine testing, property-based testing, and Kover coverage. Follows TDD methodology with idiomatic Kotlin practices. Use when writing or debugging Kotlin tests."
metadata:
  origin: ECC
---

# Kotlin Testing Patterns

Comprehensive Kotlin testing patterns for writing reliable, maintainable tests following TDD methodology with Kotest and MockK.

## When to Use

- Writing new Kotlin functions or classes
- Adding test coverage to existing Kotlin code
- Implementing property-based tests
- Following TDD workflow in Kotlin projects
- Configuring Kover for code coverage

## How It Works

1. **Identify target code** — Find the function, class, or module to test
2. **Write a Kotest spec** — Choose a spec style (StringSpec, FunSpec, BehaviorSpec) matching the test scope
3. **Mock dependencies** — Use MockK to isolate the unit under test
4. **Run tests (RED)** — Verify the test fails with the expected error
5. **Implement code (GREEN)** — Write minimal code to pass the test
6. **Refactor** — Improve the implementation while keeping tests green
7. **Check coverage** — Run `./gradlew koverHtmlReport` and verify 80%+ coverage

## Quick Reference

- **Kotest specs** — StringSpec, FunSpec, BehaviorSpec, DescribeSpec examples in [references/kotlin-testing-examples.md](references/kotlin-testing-examples.md)
- **Mocking** — MockK setup, coroutine mocking, argument capture in [references/kotlin-testing-examples.md](references/kotlin-testing-examples.md)
- **TDD walkthrough** — Full RED/GREEN/REFACTOR cycle with EmailValidator (see TDD Workflow section below)
- **Coverage** — Kover configuration and commands in [references/kotlin-testing-examples.md](references/kotlin-testing-examples.md)
- **Ktor testing** — testApplication setup in [references/kotlin-testing-examples.md](references/kotlin-testing-examples.md)

## TDD Workflow for Kotlin

### The RED-GREEN-REFACTOR Cycle

```
RED     -> Write a failing test first
GREEN   -> Write minimal code to pass the test
REFACTOR -> Improve code while keeping tests green
REPEAT  -> Continue with next requirement
```

### Step-by-Step TDD in Kotlin

```kotlin
// Step 1: Define the interface/signature
// EmailValidator.kt
package com.example.validator

fun validateEmail(email: String): Result<String> {
    TODO("not implemented")
}

// Step 2: Write failing test (RED)
// EmailValidatorTest.kt
package com.example.validator

import io.kotest.core.spec.style.StringSpec
import io.kotest.matchers.result.shouldBeFailure
import io.kotest.matchers.result.shouldBeSuccess

class EmailValidatorTest : StringSpec({
    "valid email returns success" {
        validateEmail("user@example.com").shouldBeSuccess("user@example.com")
    }

    "empty email returns failure" {
        validateEmail("").shouldBeFailure()
    }

    "email without @ returns failure" {
        validateEmail("userexample.com").shouldBeFailure()
    }
})

// Step 3: Run tests - verify FAIL
// $ ./gradlew test
// EmailValidatorTest > valid email returns success FAILED
//   kotlin.NotImplementedError: An operation is not implemented

// Step 4: Implement minimal code (GREEN)
fun validateEmail(email: String): Result<String> {
    if (email.isBlank()) return Result.failure(IllegalArgumentException("Email cannot be blank"))
    if ('@' !in email) return Result.failure(IllegalArgumentException("Email must contain @"))
    val regex = Regex("^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$")
    if (!regex.matches(email)) return Result.failure(IllegalArgumentException("Invalid email format"))
    return Result.success(email)
}

// Step 5: Run tests - verify PASS
// $ ./gradlew test
// EmailValidatorTest > valid email returns success PASSED
// EmailValidatorTest > empty email returns failure PASSED
// EmailValidatorTest > email without @ returns failure PASSED

// Step 6: Refactor if needed, verify tests still pass
```

## Detailed Examples

詳細は [references/kotlin-testing-examples.md](references/kotlin-testing-examples.md) を参照してください。

The reference file covers:

- Kotest Spec Styles (StringSpec, FunSpec, BehaviorSpec, DescribeSpec)
- Kotest Matchers (core matchers, custom matchers)
- MockK (basic mocking, coroutine mocking, argument capture, spy)
- Coroutine Testing (runTest, Flows, TestDispatcher)
- Property-Based Testing (Kotest property testing, custom generators)
- Data-Driven Testing (withData)
- Test Lifecycle and Fixtures (BeforeTest/AfterTest, Kotest Extensions)
- Kover Coverage (Gradle configuration, commands, targets)
- Ktor testApplication Testing
- Testing Commands (Gradle commands)
- Best Practices (DO / DON'T lists)
- Integration with CI/CD (GitHub Actions example)

**Remember**: Tests are documentation. They show how your Kotlin code is meant to be used. Use Kotest's expressive matchers to make tests readable and MockK for clean mocking of dependencies.
