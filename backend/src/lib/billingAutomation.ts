import { prisma } from './prisma';
import {
  ensureInvoiceForEncounter,
  recalculateInvoiceTotals,
} from './invoiceService';

/**
 * Automated Billing Service
 * Adds billable line items to the encounter's single invoice.
 */

export class BillingAutomationService {
  /**
   * Add invoice line items for every test on a lab order.
   */
  static async processLabOrderBilling(labOrderId: string, encounterId: string): Promise<void> {
    const labOrder = await prisma.labOrder.findUnique({
      where: { id: labOrderId },
      include: {
        results: {
          include: {
            labTest: true,
          },
        },
      },
    });

    if (!labOrder) {
      throw new Error('Lab order not found');
    }

    const invoice = await ensureInvoiceForEncounter(encounterId);
    if (!invoice) {
      throw new Error('Encounter not found');
    }

    for (const result of labOrder.results) {
      const existingItem = await prisma.invoiceItem.findFirst({
        where: {
          invoiceId: invoice.id,
          itemType: 'LAB',
          refId: result.labTestId,
        },
      });

      if (existingItem) continue;

      await prisma.invoiceItem.create({
        data: {
          invoiceId: invoice.id,
          itemType: 'LAB',
          refId: result.labTestId,
          description: result.labTest.name,
          quantity: 1,
          unitPrice: result.labTest.price,
          lineTotal: result.labTest.price,
        },
      });
    }

    await recalculateInvoiceTotals(invoice.id);
  }

  /**
   * Add an invoice line item for a configured service.
   */
  static async processServiceBilling(encounterId: string, serviceCode: string): Promise<void> {
    const service = await prisma.service.findUnique({
      where: { code: serviceCode },
    });

    if (!service) {
      throw new Error(`Service ${serviceCode} not found`);
    }

    const invoice = await ensureInvoiceForEncounter(encounterId);
    if (!invoice) {
      throw new Error('Encounter not found');
    }

    const existingItem = await prisma.invoiceItem.findFirst({
      where: {
        invoiceId: invoice.id,
        itemType: 'SERVICE',
        refId: service.code,
      },
    });

    if (!existingItem) {
      await prisma.invoiceItem.create({
        data: {
          invoiceId: invoice.id,
          itemType: 'SERVICE',
          refId: service.code,
          description: service.name,
          quantity: 1,
          unitPrice: service.price,
          lineTotal: service.price,
        },
      });

      await recalculateInvoiceTotals(invoice.id);
    }
  }
}
