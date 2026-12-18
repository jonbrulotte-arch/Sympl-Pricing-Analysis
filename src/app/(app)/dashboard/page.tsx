import { auth } from "@/lib/auth";
import { HAS_COST_WHERE } from "@/lib/db/case-costs";
import { prisma } from "@/lib/prisma";
import { redirect } from "next/navigation";
import { getAccessibleCustomerIds, getPermissions, productVisibilityWhere } from "@/lib/permissions";
import Link from "next/link";
import { Building2, Upload, BarChart3, Plus, FileSpreadsheet, Package, DollarSign, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { NavigatingButton } from "@/components/ui/navigating-link";
import { cn } from "@/lib/utils";
import { LocalDateTime } from "@/components/ui/local-date-time";

export default async function DashboardPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");
  const userId = session.user.id;

  const customerIds = await getAccessibleCustomerIds(userId, session.user.role);
  const permissions = await getPermissions(session.user.role);
  const isAdmin = permissions.has("admin:settings");
  const canViewCost = permissions.has("data:viewCost");

  const baseProductWhere = await productVisibilityWhere(userId, session.user.role);

  const [customers, totalProducts, productsWithCost] = await Promise.all([
    prisma.customer.findMany({
      where: isAdmin ? {} : { users: { some: { userId } } },
      select: {
        id: true,
        name: true,
        channels: { select: { id: true, name: true } },
        customerProducts: { select: { productId: true } },
        imports: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { id: true, fileName: true, rowCount: true, createdAt: true },
        },
      },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.product.count({ where: baseProductWhere }),
    prisma.product.count({ where: { AND: [baseProductWhere, HAS_COST_WHERE] } }),
  ]);

  const totalCustomers = customers.length;
  const totalChannels = customers.reduce((sum, c) => sum + c.channels.length, 0);
  const missingCost = totalProducts - productsWithCost;

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>
          <p className="text-sm text-gray-500 mt-1">Multi-channel pricing analysis overview</p>
        </div>
        <Link href="/customers/new">
          <Button>
            <Plus className="h-4 w-4 mr-2" />
            New Customer
          </Button>
        </Link>
      </div>

      {/* Product Stats */}
      <div className={cn("grid grid-cols-1 gap-4 mb-4", canViewCost ? "md:grid-cols-4" : "md:grid-cols-2")}>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-blue-50 flex items-center justify-center">
                <Package className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <p className="text-2xl font-bold text-gray-900">{totalProducts}</p>
                <p className="text-sm text-gray-500">Products in Database</p>
              </div>
            </div>
          </CardContent>
        </Card>
        {canViewCost && (
        <>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-green-50 flex items-center justify-center">
                <DollarSign className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <p className="text-2xl font-bold text-gray-900">{productsWithCost}</p>
                <p className="text-sm text-gray-500">With Cost Data</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Link href="/products?missing=cost" className="block">
          <Card className="h-full transition-colors hover:border-blue-300">
            <CardContent className="pt-6">
              <div className="flex items-center gap-3">
                <div className="h-10 w-10 rounded-lg bg-amber-50 flex items-center justify-center">
                  <AlertTriangle className="h-5 w-5 text-amber-600" />
                </div>
                <div>
                  <p className="text-2xl font-bold text-gray-900">{missingCost}</p>
                  <p className="text-sm text-gray-500">Missing Cost Data</p>
                </div>
              </div>
            </CardContent>
          </Card>
        </Link>
        </>
        )}
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-purple-50 flex items-center justify-center">
                <BarChart3 className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <p className="text-2xl font-bold text-gray-900">{totalChannels}</p>
                <p className="text-sm text-gray-500">Sales Channels</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Customer/Channel stats */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-8">
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-gray-100 flex items-center justify-center">
                <Building2 className="h-5 w-5 text-gray-600" />
              </div>
              <div>
                <p className="text-2xl font-bold text-gray-900">{totalCustomers}</p>
                <p className="text-sm text-gray-500">Customers</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg bg-gray-100 flex items-center justify-center">
                <Upload className="h-5 w-5 text-gray-600" />
              </div>
              <div>
                <p className="text-2xl font-bold text-gray-900">
                  {customers.reduce((sum, c) => sum + c.customerProducts.length, 0)}
                </p>
                <p className="text-sm text-gray-500">Customer–Product Links</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Customer List */}
        <div className="lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Your Customers</CardTitle>
            </CardHeader>
            <CardContent>
              {customers.length === 0 ? (
                <div className="text-center py-12">
                  <Building2 className="h-12 w-12 text-gray-400 mx-auto mb-4" />
                  <p className="text-gray-500 mb-4">No customers yet. Create your first customer to get started.</p>
                  <Link href="/customers/new">
                    <Button>
                      <Plus className="h-4 w-4 mr-2" />
                      Create Customer
                    </Button>
                  </Link>
                </div>
              ) : (
                <div className="divide-y divide-gray-200">
                  {customers.map((customer) => (
                    <div key={customer.id} className="py-4">
                      <div className="flex items-center justify-between">
                        <Link
                          href={`/customers/${customer.id}`}
                          className="text-sm font-medium text-gray-900 hover:text-blue-600"
                        >
                          {customer.name}
                        </Link>
                        <div className="flex items-center gap-2">
                          <NavigatingButton href={`/customers/${customer.id}/analysis`} variant="outline" size="sm" className="h-7 text-xs" loadingText="Loading...">
                            <BarChart3 className="h-3 w-3 mr-1" />
                            Analyze
                          </NavigatingButton>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 mt-1.5">
                        <span className="text-xs text-gray-500">{customer.channels.length} channels</span>
                        <span className="text-xs text-gray-500">&middot;</span>
                        <span className="text-xs text-gray-500">{customer.customerProducts.length} products</span>
                        {customer.imports[0] && (
                          <>
                            <span className="text-xs text-gray-500">&middot;</span>
                            <span className="text-xs text-gray-500">
                              Last import: <LocalDateTime value={customer.imports[0].createdAt} dateOnly />
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div>
          {/* Quick Actions */}
          <Card className="mt-4">
            <CardHeader>
              <CardTitle className="text-base">Quick Actions</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {permissions.has("import:upload") && (
                <Link href="/products/import" className="block">
                  <Button variant="outline" className="w-full justify-start h-9 text-sm">
                    <FileSpreadsheet className="h-4 w-4 mr-2" />
                    Import Products
                  </Button>
                </Link>
              )}
              <Link href="/customers/new" className="block">
                <Button variant="outline" className="w-full justify-start h-9 text-sm">
                  <Plus className="h-4 w-4 mr-2" />
                  New Customer
                </Button>
              </Link>
              <Link href="/projects" className="block">
                <Button variant="outline" className="w-full justify-start h-9 text-sm">
                  <Plus className="h-4 w-4 mr-2" />
                  New Project
                </Button>
              </Link>
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
