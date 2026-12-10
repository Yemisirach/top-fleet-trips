from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import Optional
from pydantic import BaseModel, Field


class TripWorkflowState(str, Enum):
    draft = "draft"
    available = "available"
    assigned = "assigned"
    dispatched = "dispatched"
    done = "done"
    cancelled = "cancelled"


class TripLocation(BaseModel):
    id: Optional[str] = None
    name: str


class TripExpenseType(BaseModel):
    id: Optional[str] = None
    name: str


class TripRevenueType(BaseModel):
    id: Optional[str] = None
    name: str


class TripExpenseLine(BaseModel):
    id: Optional[str] = None
    expense_type_id: Optional[str] = None
    description: str
    amount: float = 0
    quantity: float = 1


class TripRevenueLine(BaseModel):
    id: Optional[str] = None
    revenue_type_id: Optional[str] = None
    description: str
    amount: float = 0
    quantity: float = 1


class TripFinancialTemplateExpenseLine(BaseModel):
    id: Optional[str] = None
    expense_type_id: Optional[str] = None
    description: str
    amount: float = 0
    quantity: float = 1


class TripFinancialTemplateRevenueLine(BaseModel):
    id: Optional[str] = None
    revenue_type_id: Optional[str] = None
    description: str
    amount: float = 0
    quantity: float = 1


class TripFinancialTemplate(BaseModel):
    id: Optional[str] = None
    name: str
    expense_lines: list[TripFinancialTemplateExpenseLine] = Field(default_factory=list)
    revenue_lines: list[TripFinancialTemplateRevenueLine] = Field(default_factory=list)


class TripTimelineEntry(BaseModel):
    id: Optional[str] = None
    trip_id: Optional[str] = None
    message: str
    created_at: datetime = Field(default_factory=datetime.utcnow)


class TripTimeline(BaseModel):
    id: Optional[str] = None
    trip_id: Optional[str] = None
    entries: list[TripTimelineEntry] = Field(default_factory=list)


class TripReceivableLine(BaseModel):
    id: Optional[str] = None
    description: str
    amount: float = 0
    quantity: float = 1


class TripReceivable(BaseModel):
    id: Optional[str] = None
    reference: str
    trip_id: Optional[str] = None
    receivable_type: str
    customer_name: Optional[str] = None
    contact: Optional[str] = None
    amount_due: float = 0
    payment_reference: Optional[str] = None
    state: str = "draft"
    line_ids: list[TripReceivableLine] = Field(default_factory=list)


class FleetVehicleSupervisor(BaseModel):
    vehicle_id: str
    user_id: str
