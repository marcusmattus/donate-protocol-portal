import { TestimonialDeck } from "@/components/testimonial-deck"

export const metadata = { title: "Testimonials" }

/**
 * The page holds the component and nothing else — no nav, no footer — so the
 * section can be lifted into a real page without unpicking a layout first.
 *
 * The ground colour is set here rather than inherited: the app's `body` is
 * `bg-background`, which is the dark terminal palette, and this component is
 * in the light register.
 */
export default function TestimonialsPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-[#FAFAFA] px-6 py-20">
      <h1 className="max-w-xl text-center text-3xl font-bold tracking-tight text-[#09090B] sm:text-4xl">
        What people are saying
      </h1>
      <p className="mt-3 max-w-md text-center text-[0.9375rem] text-[#71717A]">
        Placeholder copy — swap the array for real quotes before shipping.
      </p>

      <div className="mt-14 flex w-full justify-center">
        <TestimonialDeck />
      </div>
    </main>
  )
}
