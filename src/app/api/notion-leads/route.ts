import { NextResponse } from 'next/server';
import { contactFormSchema } from '@/lib/validators';
import { Client } from '@notionhq/client';
import { Resend } from 'resend';

const notion = new Client({ auth: process.env.NOTION_API_KEY });
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID;

export async function POST(request: Request) {
    if (!NOTION_DATABASE_ID) {
        return NextResponse.json(
            { success: false, error: 'Notion database ID not configured' },
            { status: 500 }
        );
    }

    try {
        const body = await request.json();
        const result = contactFormSchema.safeParse(body);

        if (!result.success) {
            return NextResponse.json(
                { success: false, error: 'Validation failed', details: result.error.flatten().fieldErrors },
                { status: 400 }
            );
        }

        const data = result.data;

        // Honeypot check
        if (data.honeypot && data.honeypot.length > 0) {
            return NextResponse.json({ success: true });
        }

        const serviceLabel = SERVICE_LABELS[data.service as keyof typeof SERVICE_LABELS] || data.service || 'General Inquiry';

        await notion.pages.create({
            parent: { database_id: NOTION_DATABASE_ID },
            properties: {
                'Name': { title: [{ text: { content: data.fullName } }] },
                'Email': { email: data.email },
                'Phone': { phone_number: data.phone || null },
                'Service Interested In': { select: { name: serviceLabel } },
                'Message': { rich_text: [{ text: { content: data.message || '' } }] },
                'Status': { select: { name: 'New Lead' } },
                'Source': { select: { name: 'Inbound' } },
            },
        });

        // Email a copy without changing the existing Notion delivery.
        // A notification failure must not make visitors retry a saved lead.
        const apiKey = process.env.RESEND_API_KEY;
        if (apiKey) {
            try {
                const resend = new Resend(apiKey);
                const { error } = await resend.emails.send({
                    from: `Digital Helper <${process.env.RESEND_FROM_EMAIL || 'onboarding@resend.dev'}>`,
                    to: ['digitalhelperwebsite@gmail.com'],
                    replyTo: data.email,
                    subject: 'New Digital Helper website inquiry',
                    text: [
                        `Name: ${data.fullName}`,
                        `Email: ${data.email}`,
                        data.phone && `Phone: ${data.phone}`,
                        data.company && `Company: ${data.company}`,
                        data.website && `Website: ${data.website}`,
                        `Service: ${serviceLabel}`,
                        '',
                        data.message || '',
                    ].filter(line => line !== undefined && line !== null).join('\n'),
                });

                if (error) {
                    console.error('[notion-leads] Gmail notification rejected:', error.name);
                }
            } catch {
                console.error('[notion-leads] Gmail notification failed');
            }
        } else {
            console.warn('[notion-leads] RESEND_API_KEY missing; Gmail notification skipped');
        }

        return NextResponse.json({ success: true, message: 'Lead submitted to Notion CRM' });
    } catch (error) {
        console.error('Notion API error:', error);
        return NextResponse.json(
            { success: false, error: 'Failed to submit lead to Notion CRM' },
            { status: 500 }
        );
    }
}

const SERVICE_LABELS = {
    'web-design': 'Web Design & Development',
    'seo': 'SEO & Local Search',
    'ai-automation': 'AI Automation',
    'lead-generation': 'Lead Generation',
    'reputation-management': 'Reputation Management',
    'custom': 'Custom Solution',
} as const;

// Health check
export async function GET() {
    return NextResponse.json({ status: 'ok', endpoint: 'notion-leads' });
}
