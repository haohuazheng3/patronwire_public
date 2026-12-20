"use client";
/**
 * One line under the interval switch when the pricing link carried a promotion code (?promo=CODE). Nothing is
 * rendered on the server or without a code: the page stays static, and the code is in the address, not the HTML.
 */
import { usePricing } from "./PricingContext";

export function PromoNote({ className = "" }: { className?: string }) {
  const { promo } = usePricing();
  if (!promo) return null;
  return (
    <p className={`text-sm text-ink-2 ${className}`} role="status">
      Promo code <span className="num font-medium text-ink">{promo}</span> will be applied at checkout.
    </p>
  );
}
