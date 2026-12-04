/**
 * Transaction manager for coordinating multi-step operations with rollback support
 *
 * Implements Requirements 3.1, 3.2, 3.3, 3.4, 3.5: Transaction Management and Rollback
 * Property 11: Upload rollback on DB failure
 * Property 12: DB preservation on storage failure
 * Property 13: File move rollback
 * Property 14: Transaction step tracking
 * Property 15: Rollback failure notification
 *
 * @module TransactionManager
 */

import { logger } from './Logger'

/**
 * Represents a single step in a transaction
 * Each step must provide both an execute and rollback function
 */
export interface TransactionStep {
  /**
   * Unique name for this step (used in logging and error messages)
   */
  name: string

  /**
   * Function to execute this step
   * Should throw an error if the step fails
   */
  execute: () => Promise<void>

  /**
   * Function to rollback this step
   * Called in reverse order if any step fails
   * Should throw an error if rollback fails
   */
  rollback: () => Promise<void>
}

/**
 * Result of a rollback operation
 */
export interface RollbackResult {
  /**
   * Whether the rollback completed successfully
   */
  success: boolean

  /**
   * Errors that occurred during rollback (if any)
   */
  errors: Array<{ step: string; error: string }>
}

/**
 * Manages multi-step transactions with automatic rollback on failure
 */
export class TransactionManager {
  private steps: TransactionStep[] = []
  private executedSteps: TransactionStep[] = []
  private isExecuting: boolean = false

  addStep(step: TransactionStep): void {
    if (this.isExecuting) {
      throw new Error('Cannot add steps while transaction is executing')
    }

    this.steps.push(step)
  }

  /**
   * Executes all transaction steps in order.
   * If any step fails, automatically rolls back all executed steps and throws TransactionError
   * preserving both the original cause and any rollback failures.
   */
  async execute(): Promise<void> {
    if (this.isExecuting) {
      throw new Error('Transaction is already executing')
    }

    this.isExecuting = true
    this.executedSteps = []

    try {
      for (const step of this.steps) {
        try {
          await step.execute()
          this.executedSteps.push(step)
        } catch (error) {
          const rollbackResult = await this.rollback()

          const errorMessage = error instanceof Error ? error.message : String(error)
          const rollbackInfo = rollbackResult.success
            ? 'All changes have been rolled back successfully.'
            : `Rollback completed with errors. Manual cleanup may be required: ${
                rollbackResult.errors.map(rollbackError => `${rollbackError.step}: ${rollbackError.error}`).join(', ')
              }`

          if (!rollbackResult.success) {
            logger.error('Transaction rollback completed with errors', {
              operation: 'transaction.execute',
              failedStep: step.name,
              originalError: errorMessage,
              rollbackErrors: rollbackResult.errors,
            })
          }

          throw new TransactionError(
            `Transaction failed at step "${step.name}": ${errorMessage}. ${rollbackInfo}`,
            step.name,
            rollbackResult.success,
            rollbackResult.errors,
            error
          )
        }
      }
    } finally {
      this.isExecuting = false
    }
  }

  /**
   * Rolls back all executed steps in reverse order
   */
  async rollback(): Promise<RollbackResult> {
    const errors: Array<{ step: string; error: string }> = []
    const stepsToRollback = [...this.executedSteps].reverse()

    for (const step of stepsToRollback) {
      try {
        await step.rollback()
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error)
        logger.error('Transaction step rollback failed', {
          operation: 'transaction.rollback',
          step: step.name,
          error: errorMessage,
        })
        errors.push({
          step: step.name,
          error: errorMessage,
        })
      }
    }

    return {
      success: errors.length === 0,
      errors,
    }
  }

  getSteps(): string[] {
    return this.steps.map(step => step.name)
  }

  getExecutedSteps(): string[] {
    return this.executedSteps.map(step => step.name)
  }

  reset(): void {
    if (this.isExecuting) {
      throw new Error('Cannot reset while transaction is executing')
    }

    this.steps = []
    this.executedSteps = []
  }
}

/**
 * Error thrown when a transaction fails
 * Includes information about which step failed, rollback status, and original cause
 */
export class TransactionError extends Error {
  constructor(
    message: string,
    public failedStep: string,
    public rollbackSuccess: boolean,
    public rollbackErrors: Array<{ step: string; error: string }> = [],
    public originalError?: unknown
  ) {
    super(message, originalError !== undefined ? { cause: originalError } : undefined)
    this.name = 'TransactionError'
  }
}
